"""pytest 运行入口:一个 Flow 是一条用例,一个 Task 是一个 Allure 步骤。"""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import sys
import traceback
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import allure
import pytest
from jinja2 import Environment, StrictUndefined, TemplateError

from bigbear_test_runner import agent, plan_loader, prompt_builder


_PLAN = None
_PROJECT = None


def _load_context():
    global _PLAN, _PROJECT
    if _PLAN is None:
        _PLAN, _PROJECT = plan_loader.load_plan(
            os.environ["AIQE_PLAN_ID"],
            os.environ["AIQE_PROJECT_DIR"],
        )
    return _PLAN, _PROJECT


def pytest_generate_tests(metafunc) -> None:
    if "flow_index" not in metafunc.fixturenames:
        return
    plan, _ = _load_context()
    metafunc.parametrize(
        "flow_index",
        range(len(plan.flows)),
        ids=[flow.id for flow in plan.flows],
    )


def _render_inputs(
    task: plan_loader.Task,
    context: Mapping[str, Any],
) -> dict[str, str]:
    jinja = Environment(undefined=StrictUndefined, autoescape=False)
    rendered = {}
    for item in task.inputs:
        try:
            rendered[item.name] = jinja.from_string(item.value).render(context)
        except TemplateError as e:
            raise ValueError(
                f"输入参数 {item.name!r} 渲染失败: {item.value!r}: {e}",
            ) from e
    return rendered


def _parse_task_result(text: str) -> dict[str, Any]:
    for line in reversed(text.splitlines()):
        if line.strip().startswith("[task-result]"):
            payload = line.strip()[len("[task-result]"):].strip()
            try:
                result = json.loads(payload)
            except json.JSONDecodeError as e:
                raise ValueError(f"task-result 不是合法 JSON: {e}") from e
            if not isinstance(result, dict):
                raise ValueError("task-result 必须是 JSON object")
            status = str(result.get("status", "")).upper()
            if status not in {"PASS", "FAIL"}:
                raise ValueError("task-result.status 只能是 PASS 或 FAIL")
            outputs = result.get("outputs")
            if not isinstance(outputs, dict):
                raise ValueError("task-result.outputs 必须是 JSON object")
            result["status"] = status
            return result
    raise ValueError("Agent 未输出 [task-result] 最终结果")


def _read_output(outputs: Mapping[str, Any], path: str) -> Any:
    value: Any = outputs
    for key in path.split("."):
        if not isinstance(value, Mapping) or key not in value:
            raise ValueError(f"Agent outputs 缺少取值路径: {path}")
        value = value[key]
    return value


async def _run_agent(
    user_message: str,
    flow_id: str,
    project: plan_loader.ProjectBundle,
    *,
    extra_system_prompt: str,
    debug: bool,
    skills_dirs: list[str],
) -> str:
    if os.environ.get("AIQE_EXECUTOR", "").strip().lower() == "acp":
        # ACP 执行器:task 委派给真实 dsh agent(acp profile),替代 agentscope
        # 迷你 harness。系统提示已由 acp 会话承载,extra_system_prompt 并入消息尾。
        message = f"{user_message}\n\n【补充约束】\n{extra_system_prompt}" if extra_system_prompt else user_message
        harness_dir = os.environ.get("AIQE_HARNESS_DIR", r"E:/deepseek-harness")
        model = os.environ.get("AGENT_AI_MODEL") or os.environ.get("DSH_BIGBEAR_AGENT_AI_MODEL")
        executor = _acp_executor(harness_dir, model, debug)
        try:
            return await executor.run_task(message)
        finally:
            await executor.close()

    return await agent.run_streaming(
        user_message,
        flow_id=flow_id,
        system_prompt=prompt_builder.build_system_prompt(extra_system_prompt),
        debug=debug,
        skills_dirs=skills_dirs,
        project=project,
    )


def _acp_executor(harness_dir: str, model: str | None, debug: bool):
    """惰性创建进程级 ACP 执行器(xdist worker 内复用同一 server 连接)。"""
    global _acp_executor_instance
    try:
        from bigbear_test_runner.acp_client import AcpTaskExecutor
    except ImportError as e:
        raise RuntimeError(f"ACP 执行器不可用: {e}") from e
    if _acp_executor_instance is None:
        _acp_executor_instance = AcpTaskExecutor(harness_dir, model=model, debug=debug)
    return _acp_executor_instance


_acp_executor_instance = None


def _close_browser(browser_session: str, flow_index: int = 0) -> None:
    """Flow 收尾清理浏览器。

    bigbear-web-cli 拉起的浏览器是 detached 进程，playwright-cli 的
    session close 关不到它们；只有按本 Flow 专用 CDP 端口杀主进程才收干净。
    """
    web_cli = prompt_builder._venv_command(Path.cwd(), "bigbear-web-cli")
    if Path(web_cli).exists():
        subprocess.run(
            [web_cli, "--port", str(9300 + flow_index * 10), "kill"],
            capture_output=True,
            check=False,
        )
    playwright_cli = shutil.which("playwright-cli")
    if playwright_cli:
        subprocess.run(
            [playwright_cli, f"-s={browser_session}", "close"],
            capture_output=True,
            check=False,
        )


def _record_task(
    flow_index: int,
    flow: plan_loader.Flow,
    task_index: int,
    task: plan_loader.Task,
    status: str,
    reason: str,
) -> None:
    """把单 task 结果落成独立 JSON 文件,供 executor 聚合为 batch_result.json。

    一 task 一文件:xdist 多 worker 并发执行时互不覆写。未配置
    AIQE_TASK_RESULTS_DIR(旧调用方)时静默跳过,不影响执行。
    """
    results_dir = os.environ.get("AIQE_TASK_RESULTS_DIR")
    if not results_dir:
        return
    run_id = os.environ.get("AIQE_RUN_ID", "run")
    record = {
        "flow_index": flow_index,
        "flow_id": flow.id,
        "task_index": task_index,
        "title": task.title,
        "type": task.type.value,
        "status": status,
        "reason": reason,
    }
    target = Path(results_dir) / f"{run_id}-{flow_index:03d}-{task_index:03d}.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def test_flow(flow_index: int) -> None:
    plan, project = _load_context()
    flow = plan.flows[flow_index]
    browser_session = f"aiqe-{os.environ['AIQE_RUN_ID']}-{flow_index}"
    extra_system_prompt = os.environ.get("AIQE_EXTRA_SYSTEM_PROMPT", "")
    skills_dirs = json.loads(os.environ.get("AIQE_SKILLS_DIRS", "[]"))
    debug = os.environ.get("AIQE_DEBUG") == "1"
    context: dict[str, Any] = dict(project.env.values) if project.env else {}
    task_timeout_s = float(os.environ.get("AIQE_TASK_TIMEOUT_S", "600") or 600)

    allure.dynamic.title(flow.title or flow.id)
    allure.dynamic.parent_suite(plan.name or plan.id)
    allure.dynamic.suite(plan.id)
    allure.dynamic.parameter("flow_id", flow.id)
    for tag in flow.tags:
        allure.dynamic.tag(tag)

    failures: list[str] = []
    try:
        for task_index, task in enumerate(flow.tasks):
            with allure.step(f"{task_index + 1}. {task.title}"):
                # 一个 task 的失败只影响自己与其下游依赖，不再中断整个 flow：
                # 负向用例插在中间曾吞掉同 flow 后续全部 task，逼出多轮全量重跑。
                try:
                    inputs = _render_inputs(task, context)
                except ValueError as e:
                    reason = f"依赖断裂，跳过（上游 task 未产出所需输出）: {e}"
                    _record_task(flow_index, flow, task_index, task, "SKIP", reason)
                    allure.attach(reason, "Skip", allure.attachment_type.TEXT)
                    continue
                context.update(inputs)
                allure.attach(
                    json.dumps(inputs, ensure_ascii=False, indent=2),
                    "Input",
                    allure.attachment_type.JSON,
                )

                try:
                    detail = prompt_builder.build_task_message(
                        plan,
                        flow,
                        task,
                        task_index,
                        project,
                        inputs,
                        browser_session=browser_session,
                        context=context,
                        flow_index=flow_index,
                    )
                    allure.attach(detail, "Detail", allure.attachment_type.TEXT)

                    raw_result = asyncio.run(
                        asyncio.wait_for(
                            _run_agent(
                                detail,
                                flow.id,
                                project,
                                extra_system_prompt=extra_system_prompt,
                                debug=debug,
                                skills_dirs=skills_dirs,
                            ),
                            timeout=task_timeout_s,
                        ),
                    )
                except TimeoutError:
                    # Python 3.11+ asyncio.wait_for 抛内建 TimeoutError（asyncio.TimeoutExpired 已合并）。
                    reason = f"task 超时（>{task_timeout_s:.0f}s），已中止该 task 继续 flow"
                    allure.attach(reason, "Output", allure.attachment_type.TEXT)
                    _record_task(flow_index, flow, task_index, task, "FAIL", reason)
                    failures.append(f"#{task_index} {task.title}: {reason}")
                    continue
                except Exception as e:
                    allure.attach(
                        traceback.format_exc(),
                        "Output",
                        allure.attachment_type.TEXT,
                    )
                    _record_task(flow_index, flow, task_index, task, "FAIL", str(e))
                    failures.append(f"#{task_index} {task.title}: {e}")
                    continue

                allure.attach(
                    raw_result,
                    "Agent 原始输出",
                    allure.attachment_type.TEXT,
                )
                try:
                    result = _parse_task_result(raw_result)
                except ValueError as first_error:
                    # 协议兜底：内层 agent 偶发忘吐结果行（实测 4/22）。agent 每次全新
                    # 构建无记忆，重试只能整 Task 重跑一次；仍失败才判 FAIL 留痕。
                    if os.environ.get("AIQE_TASK_RESULT_RETRY", "1") == "0":
                        reason = f"Agent 未给出合法 task-result: {first_error}"
                        _record_task(flow_index, flow, task_index, task, "FAIL", reason)
                        failures.append(f"#{task_index} {task.title}: {reason}")
                        continue
                    allure.attach(
                        "首次执行未输出合法 [task-result] 行，自动重试一次",
                        "Retry",
                        allure.attachment_type.TEXT,
                    )
                    try:
                        raw_retry = asyncio.run(
                            asyncio.wait_for(
                                _run_agent(
                                    detail,
                                    flow.id,
                                    project,
                                    extra_system_prompt=extra_system_prompt,
                                    debug=debug,
                                    skills_dirs=skills_dirs,
                                ),
                                timeout=task_timeout_s,
                            ),
                        )
                    except Exception as retry_error:  # noqa: BLE001 - 重试任何失败都回落 FAIL 留痕
                        reason = (
                            f"Agent 未给出合法 task-result 且重试未完成: "
                            f"首次={first_error}; 重试={retry_error}"
                        )
                        _record_task(flow_index, flow, task_index, task, "FAIL", reason)
                        failures.append(f"#{task_index} {task.title}: {reason}")
                        continue
                    allure.attach(
                        raw_retry,
                        "Agent 重试输出",
                        allure.attachment_type.TEXT,
                    )
                    try:
                        result = _parse_task_result(raw_retry)
                        result["_retried"] = True
                    except ValueError:
                        reason = f"Agent 两次执行均未给出合法 task-result: {first_error}"
                        _record_task(flow_index, flow, task_index, task, "FAIL", reason)
                        failures.append(f"#{task_index} {task.title}: {reason}")
                        continue
                if result.pop("_retried", False):
                    result["reason"] = f"[重试后] {result.get('reason', '')}"
                allure.attach(
                    json.dumps(result, ensure_ascii=False, indent=2),
                    "Output",
                    allure.attachment_type.JSON,
                )
                _record_task(
                    flow_index, flow, task_index, task,
                    result["status"], str(result.get("reason") or ""),
                )

                if result["status"] == "FAIL":
                    failures.append(
                        f"#{task_index} {task.title}: {result.get('reason') or '执行失败'}"
                    )
                    continue

                try:
                    for output in task.outputs:
                        context[output.name] = _read_output(
                            result["outputs"],
                            output.value,
                        )
                except ValueError as e:
                    reason = str(e)
                    _record_task(flow_index, flow, task_index, task, "FAIL", reason)
                    failures.append(f"#{task_index} {task.title}: {reason}")
                    continue
    finally:
        allure.attach(
            json.dumps(context, ensure_ascii=False, indent=2),
            "Flow Context",
            allure.attachment_type.JSON,
        )
        if any(
            task.type in (plan_loader.CaseType.WEB, plan_loader.CaseType.API)
            for task in flow.tasks
        ):
            _close_browser(browser_session, flow_index)
    if failures:
        # flow 级仍判失败（allure/退出码如实反映），但全部 task 结果已落盘，
        # batch_result.json 拿到的是完整覆盖而非被中断的残卷。
        pytest.fail(
            f"flow 内 {len(failures)}/{len(flow.tasks)} 个 task 未通过（均已执行留痕）: "
            + "；".join(failures)
        )
