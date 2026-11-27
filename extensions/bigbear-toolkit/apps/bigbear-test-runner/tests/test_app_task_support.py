"""app task type 支持测试。

覆盖四块新能力:
- plan_loader:app 类型 task 经 AI-自动化测试用例/app/_index.yaml 正常解析
- prompt_builder:app 用例按 uitest(steps/expected)渲染,带执行方式与测试设备,不带 Browser Session
- executor:AGENT_AI_API_KEY 认 DSH_BIGBEAR_AGENT_AI_API_KEY 别名;batch_result.json 聚合
- pytest_flow_case:_record_task 一 task 一文件落盘
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from bigbear_test_runner import plan_loader, prompt_builder, pytest_flow_case
from bigbear_test_runner.executor import ExecutionError, _write_batch_result


# ---- 构造辅助 ----

def _make_app_project(project: Path, *, case_id: str = "case-app-001") -> None:
    """最小 app 项目:app 用例索引 + 用例 yaml,结构对齐 web 链约定。"""
    (project / "AI-自动化测试用例" / "app").mkdir(parents=True)
    (project / "AI-自动化测试用例" / "app" / "_index.yaml").write_text(
        f"{case_id}:\n  case_id: {case_id}\n  case_path: 登录/登录_冒烟.yaml\n",
        encoding="utf-8",
    )
    case_file = project / "AI-自动化测试用例" / "app" / "登录" / "登录_冒烟.yaml"
    case_file.parent.mkdir(parents=True)
    case_file.write_text(
        "case_id: {case_id}\n"
        "case_precondition: 应用已安装\n"
        "case_content:\n"
        "  steps:\n"
        "    - 启动应用\n"
        "    - 输入账号密码\n"
        "  expected:\n"
        "    - 登录成功\n".replace("{case_id}", case_id),
        encoding="utf-8",
    )


def _app_task() -> plan_loader.Task:
    return plan_loader.Task(
        title="APP 登录冒烟",
        type=plan_loader.CaseType.APP,
        source_id="case-app-001",
        case={
            "case_precondition": "应用已安装",
            "case_content": {
                "steps": ["启动应用", "输入账号密码"],
                "expected": ["登录成功"],
            },
        },
        abs_path=Path("D:/project/AI-自动化测试用例/app/登录/登录_冒烟.yaml"),
    )


# ---- plan_loader:app 解析 ----

def test_case_type_app_exists() -> None:
    assert plan_loader.CaseType("app") is plan_loader.CaseType.APP


def test_parse_task_resolves_app_case_via_index(tmp_path: Path) -> None:
    _make_app_project(tmp_path)
    task = plan_loader._parse_task(
        tmp_path,
        {"title": "APP 登录冒烟", "type": "app", "source_id": "case-app-001"},
    )
    assert task.type is plan_loader.CaseType.APP
    assert task.case is not None
    assert task.case["case_content"]["steps"] == ["启动应用", "输入账号密码"]
    assert task.abs_path is not None and task.abs_path.exists()


def test_parse_task_still_rejects_unknown_type(tmp_path: Path) -> None:
    with pytest.raises(plan_loader.PlanLoadError, match="task.type 不支持"):
        plan_loader._parse_task(tmp_path, {"title": "x", "type": "desktop", "source_id": "s"})


# ---- prompt_builder:app 渲染 ----

def test_app_case_renders_steps_and_expected() -> None:
    plan = plan_loader.Plan(id="plan-001", name="安卓回归")
    flow = plan_loader.Flow(id="flow-001", title="登录流程", tasks=[_app_task()])
    task = _app_task()
    rendered = prompt_builder._render_case(task, {"existing": "vars"})
    assert "执行步骤:" in rendered
    assert "1. 启动应用" in rendered
    assert "- 登录成功" in rendered


def test_app_task_message_has_execution_hint_and_devices_no_browser() -> None:
    task = _app_task()
    plan = plan_loader.Plan(id="plan-001", name="安卓回归")
    flow = plan_loader.Flow(id="flow-001", title="登录流程", tasks=[task])
    project = plan_loader.ProjectBundle(
        project_dir=Path("D:/project"),
        devices=[plan_loader.Device(device_id="emu-5554", raw={"platform": "android"})],
    )
    message = prompt_builder.build_task_message(
        plan, flow, task, 0, project, {}, browser_session="aiqe-x-0",
    )
    assert "## 执行方式" in message
    assert "adb devices -l" in message
    assert "bigbear-android-cli" in message
    assert "## 测试设备" in message
    assert "emu-5554" in message
    # app 不走 playwright 浏览器会话
    assert "## Browser Session" not in message


def test_api_and_web_keep_browser_session() -> None:
    for case_type in (plan_loader.CaseType.WEB, plan_loader.CaseType.API):
        task = plan_loader.Task(title="t", type=case_type, source_id="s", case={"case_content": {"request": {}}})
        plan = plan_loader.Plan(id="p")
        flow = plan_loader.Flow(id="f", title="t", tasks=[task])
        project = plan_loader.ProjectBundle(project_dir=Path("D:/project"))
        message = prompt_builder.build_task_message(plan, flow, task, 0, project, {}, browser_session="s0")
        assert "## Browser Session" in message
        assert "## 执行方式" in message


# ---- executor:键别名回退 + batch_result 聚合 ----

def test_execute_plan_accepts_alias_key(monkeypatch: pytest.MonkeyPatch) -> None:
    """两个键都缺 → ExecutionError;只有别名 → 通过键检查并在空 flows 时返回 0。"""
    import asyncio

    from bigbear_test_runner.executor import execute_plan

    plan = plan_loader.Plan(id="p")
    project = plan_loader.ProjectBundle(project_dir=Path("."))

    monkeypatch.delenv("AGENT_AI_API_KEY", raising=False)
    monkeypatch.delenv("DSH_BIGBEAR_AGENT_AI_API_KEY", raising=False)
    with pytest.raises(ExecutionError, match="DSH_BIGBEAR_AGENT_AI_API_KEY"):
        asyncio.run(execute_plan(plan, project))

    monkeypatch.setenv("DSH_BIGBEAR_AGENT_AI_API_KEY", "sk-alias")
    # 空 flows:键检查通过后直接返回 0,不会拉起 pytest 子进程。
    assert asyncio.run(execute_plan(plan, project)) == 0


def test_write_batch_result_aggregates_task_records(tmp_path: Path) -> None:
    results = tmp_path / "task-results"
    results.mkdir()
    (results / "r-000-000.json").write_text(
        json.dumps({"flow_index": 0, "flow_id": "f1", "task_index": 0, "title": "登录", "type": "app", "status": "PASS", "reason": "ok"}, ensure_ascii=False),
        encoding="utf-8",
    )
    (results / "r-000-001.json").write_text(
        json.dumps({"flow_index": 0, "flow_id": "f1", "task_index": 1, "title": "下单", "type": "app", "status": "FAIL", "reason": "控件未找到"}, ensure_ascii=False),
        encoding="utf-8",
    )
    plan = plan_loader.Plan(id="plan-batch", name="聚合")
    flow = plan_loader.Flow(id="f1", title="主流程")
    plan.flows.append(flow)

    batch_path = _write_batch_result(tmp_path, plan, "abc123", 1)
    assert batch_path is not None and batch_path.name == "batch_result.json"
    batch = json.loads(batch_path.read_text(encoding="utf-8"))
    assert batch["plan_id"] == "plan-batch"
    assert batch["run_id"] == "abc123"
    assert batch["pytest_exit_code"] == 1
    assert len(batch["flows"]) == 1
    assert [t["status"] for t in batch["flows"][0]["tasks"]] == ["PASS", "FAIL"]


def test_write_batch_result_absent_when_no_records(tmp_path: Path) -> None:
    (tmp_path / "task-results").mkdir()
    plan = plan_loader.Plan(id="plan-empty")
    plan.flows.append(plan_loader.Flow(id="f1", title="空"))
    assert _write_batch_result(tmp_path, plan, "abc", 0) is None
    assert not (tmp_path / "batch_result.json").exists()


# ---- pytest_flow_case:逐 task 落盘 ----

def test_record_task_writes_one_file_per_task(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AIQE_TASK_RESULTS_DIR", str(tmp_path))
    monkeypatch.setenv("AIQE_RUN_ID", "run9")
    flow = plan_loader.Flow(id="f-app", title="登录流程")
    task = _app_task()
    pytest_flow_case._record_task(0, flow, 2, task, "PASS", "ok")
    files = list(tmp_path.glob("*.json"))
    assert len(files) == 1
    record = json.loads(files[0].read_text(encoding="utf-8"))
    assert record["flow_id"] == "f-app"
    assert record["task_index"] == 2
    assert record["type"] == "app"
    assert record["status"] == "PASS"


def test_record_task_skips_without_results_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("AIQE_TASK_RESULTS_DIR", raising=False)
    flow = plan_loader.Flow(id="f-app", title="登录流程")
    # 不抛异常即视为跳过
    pytest_flow_case._record_task(0, flow, 0, _app_task(), "PASS", "ok")
