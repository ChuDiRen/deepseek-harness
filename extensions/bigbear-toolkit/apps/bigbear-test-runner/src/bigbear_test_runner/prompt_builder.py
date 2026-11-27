"""把单个 Task 组装为 Agent prompt。"""
from __future__ import annotations

import json
import platform
import shutil
import sys
from typing import Any, Mapping

from jinja2 import StrictUndefined, TemplateError, Environment

from bigbear_test_runner import plan_loader

# 用例步骤/预期文本的变量渲染：与 inputs 同一上下文（环境变量 + 上游 outputs）。
# 严格模式；渲染失败保底原样输出——步骤是给 agent 的说明，不该因文案炸掉。
_CASE_JINJA = Environment(undefined=StrictUndefined, autoescape=False)


def _render_text(text: str, context: Mapping[str, Any]) -> str:
    if "{{" not in text:
        return text
    try:
        return _CASE_JINJA.from_string(text).render(context)
    except TemplateError:
        return text


def _venv_command(project_dir: Path, name: str) -> str:
    """工作区 venv 里命令的全路径（Windows 用 Scripts，其余用 bin）。

    裸命令依赖 PATH 恰好含 venv Scripts，submit 后台模式不保证——统一全路径。
    """
    sub = "Scripts" if platform.system() == "Windows" else "bin"
    exe = f"{name}.exe" if platform.system() == "Windows" else name
    return str(project_dir / ".venv-bigbear" / sub / exe)


DEFAULT_SYSTEM_PROMPT = (
    "你是大熊工具箱的自动化测试单步执行器，一次只执行当前消息里的一个 Task，"
    "不做消息之外的任何工作。"
    "\n\n硬性输出协议（最重要，违反即整条链路受损）："
    "\n执行结束的最后必须输出一行机器可读结果，格式："
    "\n`[task-result] {\"status\":\"PASS\",\"reason\":\"简要原因\",\"outputs\":{}}`"
    "\nstatus 只能是 PASS 或 FAIL；没有这一行，本次执行作废并触发整 Task 重跑。"
    "\n\n判定纪律：所有观察与验证必须基于工具的真实输出，禁止臆测页面内容或接口行为；"
    "任何预期未满足就在 reason 里写明未满足项并判 FAIL——判 FAIL 是合格交付，编造 PASS 是事故。"
    "\n\n环境故障熔断：同一障碍（浏览器起不来、CDP 连不上、命令连续报错）连续尝试 3 次仍失败，"
    "立即停止排障，输出 [task-result] FAIL 并把最后一次错误原文写进 reason；"
    "禁止手写临时脚本绕路验证、禁止超过 3 次的死磕——环境故障不是你能在 Task 内修好的。"
)


def build_system_prompt(extra: str = "") -> str:
    extra = (extra or "").strip()
    parts = [DEFAULT_SYSTEM_PROMPT, _build_env_info()]
    if extra:
        parts.append(f"【用户补充】\n{extra}")
    return "\n\n".join(parts)


def _build_env_info() -> str:
    system = platform.system()
    lines = ["## 当前运行环境(必须按此选择命令语法)"]
    lines.append(f"- 操作系统: {system} ({platform.platform()})")
    lines.append(f"- Python 解释器: {sys.executable}")
    lines.append(f"- Python 版本: {platform.python_version()}")

    if system == "Windows":
        bash_path = shutil.which("bash") or shutil.which("bash.exe")
        lines.append("- Shell(Bash 工具实际底层): cmd.exe(/c 方式调用)")
        lines.append(f"- Git Bash: {bash_path}" if bash_path else "- 未检测到 Git Bash")
        lines.append("- 路径分隔符: 反斜杠")
        lines.append("- 引号:只用双引号;单引号不会作为 quote")
        lines.append("- 环境变量:`set NAME=value`")
    else:
        shell_path = shutil.which("bash") or shutil.which("sh") or "/bin/sh"
        lines.append(f"- Shell(Bash 工具实际底层): /bin/sh(-c,执行器:{shell_path})")
        lines.append("- 环境变量:`NAME=value cmd` 或 `export NAME=value`")
    return "\n".join(lines)


def _render_devices(devices: list[plan_loader.Device]) -> str:
    if not devices:
        return "(无测试设备)"
    lines = []
    for device in devices:
        values = ", ".join(
            f"{key}={device.raw[key]!r}" for key in sorted(device.raw)
        )
        lines.append(f"- `{device.device_id}`: {values}")
    return "\n".join(lines)


def _render_case(task: plan_loader.Task, context: Mapping[str, Any]) -> str:
    if task.case is None:
        return "(无详情)"
    case = task.case
    content = case.get("case_content")
    if not isinstance(content, dict):
        return json.dumps(case, ensure_ascii=False, indent=2)

    lines = []
    if case.get("case_precondition"):
        lines.append(f"前置条件: {_render_text(str(case['case_precondition']), context)}")
    if task.type in (plan_loader.CaseType.WEB, plan_loader.CaseType.APP):
        # app 用例与 web 同构(uitest):steps 列表 + expected 列表。
        lines.append("执行步骤:")
        for index, step in enumerate(content.get("steps") or [], 1):
            lines.append(f"{index}. {_render_text(str(step), context)}")
        lines.append("预期结果:")
        for expected in content.get("expected") or []:
            lines.append(f"- {_render_text(str(expected), context)}")
    else:
        request = content.get("request") or {}
        lines.append("请求信息:")
        lines.append(json.dumps(request, ensure_ascii=False, indent=2))
        lines.append("预期结果:")
        for expected in content.get("expected") or []:
            lines.append(f"- {_render_text(str(expected), context)}")
    return "\n".join(lines)


def _render_detail(task: plan_loader.Task, context: Mapping[str, Any]) -> str:
    lines = [
        f"- type: `{task.type.value}`",
        f"- source_id: `{task.source_id}`",
    ]
    if task.abs_path is not None:
        lines.append(f"- source_path: `{task.abs_path}`")
    if task.type == plan_loader.CaseType.DYNAMIC_FUNCTION:
        lines.extend(
            [
                "- 调用 `run_dynamic_function` 工具。",
                f"- function_code 固定为 `{task.source_id}`。",
                "- context 传入本消息的 input JSON。",
                "- 禁止通过 Bash、Python 命令或临时文件执行动态函数。",
            ],
        )
    else:
        lines.append("")
        lines.append(_render_case(task, context))
    return "\n".join(lines)


def build_task_message(
    plan: plan_loader.Plan,
    flow: plan_loader.Flow,
    task: plan_loader.Task,
    task_index: int,
    project: plan_loader.ProjectBundle,
    inputs: Mapping[str, Any],
    *,
    browser_session: str,
    context: Mapping[str, Any] | None = None,
    flow_index: int = 0,
) -> str:
    """构造只包含当前 Task 的 input/detail/output 消息。

    context 是完整渲染上下文（环境变量 + 上游 outputs），用例步骤/预期文本里的
    双花括号变量按它渲染；省略时退回 inputs（兼容旧调用方）。
    """
    output_keys = [item.value for item in task.outputs]
    output_example = {key: f"<{key}>" for key in output_keys}

    sections = [
        "# 自动化测试 Task",
        "",
        f"- plan: `{plan.id}`",
        f"- flow: `{flow.id}` / {flow.title}",
        f"- task: `{task_index}` / {task.title}",
        "",
        "## Input",
        "以下 JSON 已由执行器完成 Jinja2 渲染,直接使用,不要再次解析模板:",
        "```json",
        json.dumps(dict(inputs), ensure_ascii=False, indent=2),
        "```",
        "",
        "## Detail",
        _render_detail(task, context if context is not None else inputs),
        "",
        "## Output",
    ]

    if task.outputs:
        sections.append("必须在 outputs 中返回以下键:")
        sections.extend(
            f"- `{item.value}`:写入 Flow context 的变量 `{item.name}`"
            for item in task.outputs
        )
    else:
        sections.append("该 Task 没有输出变量,outputs 必须是空对象。")

    sections.extend(
        [
            "",
            "最后一行必须是以下格式的单行 JSON,不要放进 Markdown 代码块:",
            "`[task-result] {json}`",
            "其中 status 只能是 PASS 或 FAIL,outputs 必须是 JSON object。",
            "示例:",
            "[task-result] "
            + json.dumps(
                {
                    "status": "PASS",
                    "reason": "执行成功",
                    "outputs": output_example,
                },
                ensure_ascii=False,
                separators=(",", ":"),
            ),
        ],
    )

    # 每种类型的固定执行方式:写进 Task 消息,agent 不必从 system_prompt 猜。
    # web-cli 必须给全路径:内层 agent 继承的 PATH 不保证含工作区 venv Scripts
    # (实测 web 链 5 条 task 因裸命令找不到可执行文件而 FAIL)。
    if plan_loader.CaseType.WEB:
        web_cli = _venv_command(project.project_dir, "bigbear-web-cli")
        # Flow 专用 CDP 端口:并行 xdist worker 的各 flow 必须端口隔离,
        # 否则多个 agent 抢同一端口互相杀浏览器(实测一次并行回归 13 FAIL)。
        flow_port = 9300 + flow_index * 10
    execution_hints = {
        plan_loader.CaseType.WEB: (
            f"用 {web_cli} 驱动浏览器(navigate/click/input/scroll/get/screenshot),"
            f"全局参数固定 `--port {flow_port}`(本 Flow 专用端口,并行隔离,每条命令"
            f"必须带它,禁止改用 9222 或其他任何端口)。浏览器可执行文件已由环境清单确定,"
            f"不要自行指定 chrome 路径;启动或连接失败先跑 `{web_cli} --port {flow_port} doctor`,"
            f"按体检报告修复,禁止换用其他浏览器工具或降级无头。"
            f"断言基于 get/screenshot 的真实输出,禁止臆测页面内容。"
        ),
        plan_loader.CaseType.API: (
            "一律调用 bigbear_api_cli.py execute(--project <项目根> --case-id <用例id> "
            "--ctx-file <UTF-8 JSON 文件>),禁止用 curl/requests 手拼请求替代 api-cli。"
        ),
        plan_loader.CaseType.APP: (
            "先 `adb devices -l` 确认设备在线;用 bigbear-android-cli 按用例步骤逐条驱动"
            "(launch/click/input/swipe/keyevent/dump-ui);中文输入走剪贴板粘贴方案,"
            "失败立即停止并如实上报,不做兜底重试。"
        ),
    }
    hint = execution_hints.get(task.type)
    if hint is not None:
        sections.extend(["", "## 执行方式", hint])

    if task.type in (plan_loader.CaseType.WEB, plan_loader.CaseType.API):
        session_lines = [
            f"Web 链统一用 bigbear-web-cli(自带会话化浏览器管理),会话标识 {browser_session}。",
        ]
        if task.type == plan_loader.CaseType.WEB:
            session_lines.append(f"本 Flow 专用 CDP 端口 {flow_port}:所有命令 `--port {flow_port}`,与其他并行 Flow 隔离。")
        session_lines.append("当前 Task 完成后不要关闭浏览器,后续 Task 会继续使用该会话。")
        sections.extend(["", "## Browser Session", *session_lines])

    if task.type != plan_loader.CaseType.DYNAMIC_FUNCTION:
        sections.extend(["", "## 测试设备", _render_devices(project.devices)])

    return "\n".join(sections)


__all__ = ["DEFAULT_SYSTEM_PROMPT", "build_system_prompt", "build_task_message"]
