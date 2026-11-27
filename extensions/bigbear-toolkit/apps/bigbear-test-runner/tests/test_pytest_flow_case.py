"""Flow context、Jinja2 输入和 Task 结果协议测试。"""
from __future__ import annotations

from pathlib import Path

import pytest

from bigbear_test_runner import plan_loader, pytest_flow_case


def test_render_inputs_uses_flow_context() -> None:
    task = plan_loader.Task(
        title="登录",
        type=plan_loader.CaseType.WEB,
        source_id="case-1",
        inputs=[
            plan_loader.TaskIO(name="手机号", value="{{ 手机号 }}"),
            plan_loader.TaskIO(name="URL", value="https://example.com"),
        ],
    )

    inputs = pytest_flow_case._render_inputs(task, {"手机号": "13800138001"})

    assert inputs == {
        "手机号": "13800138001",
        "URL": "https://example.com",
    }


def test_render_inputs_rejects_missing_context_variable() -> None:
    task = plan_loader.Task(
        title="登录",
        type=plan_loader.CaseType.WEB,
        source_id="case-1",
        inputs=[plan_loader.TaskIO(name="手机号", value="{{ 手机号 }}")],
    )

    with pytest.raises(ValueError, match="手机号.*渲染失败"):
        pytest_flow_case._render_inputs(task, {})


def test_parse_task_result() -> None:
    result = pytest_flow_case._parse_task_result(
        '过程说明\n[task-result] {"status":"pass","reason":"ok",'
        '"outputs":{"response":{"token":"abc"}}}',
    )

    assert result["status"] == "PASS"
    assert result["outputs"]["response"]["token"] == "abc"
    assert pytest_flow_case._read_output(result["outputs"], "response.token") == "abc"


@pytest.mark.parametrize(
    "text,error",
    [
        ("没有最终结果", "未输出"),
        ('[task-result] {"status":"UNKNOWN","outputs":{}}', "PASS 或 FAIL"),
        ('[task-result] {"status":"PASS","outputs":[]}', "JSON object"),
        ('[task-result] not-json', "合法 JSON"),
    ],
)
def test_parse_task_result_rejects_invalid_protocol(text: str, error: str) -> None:
    with pytest.raises(ValueError, match=error):
        pytest_flow_case._parse_task_result(text)


def test_flow_runs_each_task_as_step_and_updates_context(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    first = plan_loader.Task(
        title="获取账号",
        type=plan_loader.CaseType.DYNAMIC_FUNCTION,
        source_id="get_account",
        outputs=[plan_loader.TaskIO(name="手机号", value="phone_number")],
    )
    second = plan_loader.Task(
        title="登录",
        type=plan_loader.CaseType.WEB,
        source_id="login",
        inputs=[plan_loader.TaskIO(name="登录账号", value="{{ 手机号 }}")],
        case={"case_content": {"steps": ["输入账号"], "expected": ["成功"]}},
    )
    flow = plan_loader.Flow(
        id="flow-001",
        title="登录流程",
        tasks=[first, second],
    )
    pytest_flow_case._PLAN = plan_loader.Plan(
        id="plan-001",
        name="核心回归",
        flows=[flow],
    )
    pytest_flow_case._PROJECT = plan_loader.ProjectBundle(project_dir=tmp_path)
    monkeypatch.setenv("AIQE_RUN_ID", "test-run")
    monkeypatch.setenv("AIQE_SKILLS_DIRS", "[]")
    monkeypatch.setattr(pytest_flow_case, "_close_browser", lambda session, flow_index=0: None)
    messages = []

    async def _fake_run_agent(message: str, *args, **kwargs) -> str:
        messages.append(message)
        if len(messages) == 1:
            return (
                '[task-result] {"status":"PASS","reason":"ok",'
                '"outputs":{"phone_number":"13800138001"}}'
            )
        return '[task-result] {"status":"PASS","reason":"ok","outputs":{}}'

    monkeypatch.setattr(pytest_flow_case, "_run_agent", _fake_run_agent)
    try:
        pytest_flow_case.test_flow(0)
    finally:
        pytest_flow_case._PLAN = None
        pytest_flow_case._PROJECT = None

    assert len(messages) == 2
    assert "获取账号" in messages[0]
    assert "输入账号" not in messages[0]
    assert "输入账号" in messages[1]
    assert '"登录账号": "13800138001"' in messages[1]


def test_flow_fails_when_agent_output_is_missing(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    task = plan_loader.Task(
        title="输出 Token",
        type=plan_loader.CaseType.DYNAMIC_FUNCTION,
        source_id="token",
        outputs=[plan_loader.TaskIO(name="Token", value="token")],
    )
    pytest_flow_case._PLAN = plan_loader.Plan(
        id="plan-001",
        flows=[plan_loader.Flow(id="flow-001", title="流程", tasks=[task])],
    )
    pytest_flow_case._PROJECT = plan_loader.ProjectBundle(project_dir=tmp_path)
    monkeypatch.setenv("AIQE_RUN_ID", "test-run")
    monkeypatch.setenv("AIQE_SKILLS_DIRS", "[]")
    monkeypatch.setattr(pytest_flow_case, "_close_browser", lambda session, flow_index=0: None)

    async def _fake_run_agent(*args, **kwargs) -> str:
        return '[task-result] {"status":"PASS","reason":"ok","outputs":{}}'

    monkeypatch.setattr(pytest_flow_case, "_run_agent", _fake_run_agent)
    try:
        with pytest.raises(pytest.fail.Exception, match="缺少取值路径: token"):
            pytest_flow_case.test_flow(0)
    finally:
        pytest_flow_case._PLAN = None
        pytest_flow_case._PROJECT = None


def test_flow_records_every_task_even_after_failures(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """中间 task FAIL/依赖断裂不得吞掉后续 task：全部留痕后 flow 才整体判失败。"""
    results_dir = tmp_path / "task-results"
    failing = plan_loader.Task(
        title="负向用例",
        type=plan_loader.CaseType.API,
        source_id="neg-1",
    )
    dependent = plan_loader.Task(
        title="依赖上游",
        type=plan_loader.CaseType.API,
        source_id="dep-1",
        inputs=[plan_loader.TaskIO(name="Token", value="{{ token }}")],
    )
    following = plan_loader.Task(
        title="独立用例",
        type=plan_loader.CaseType.API,
        source_id="ind-1",
    )
    pytest_flow_case._PLAN = plan_loader.Plan(
        id="plan-001",
        flows=[plan_loader.Flow(id="flow-001", title="流程", tasks=[failing, dependent, following])],
    )
    pytest_flow_case._PROJECT = plan_loader.ProjectBundle(project_dir=tmp_path)
    monkeypatch.setenv("AIQE_RUN_ID", "test-run")
    monkeypatch.setenv("AIQE_SKILLS_DIRS", "[]")
    monkeypatch.setenv("AIQE_TASK_RESULTS_DIR", str(results_dir))
    monkeypatch.setattr(pytest_flow_case, "_close_browser", lambda session, flow_index=0: None)
    seen: list[str] = []

    async def _fake_run_agent(message: str, *args, **kwargs) -> str:
        for title in ("负向用例", "依赖上游", "独立用例"):
            if title in message:
                seen.append(title)
                if title == "负向用例":
                    return '[task-result] {"status":"FAIL","reason":"服务端 500","outputs":{}}'
                return '[task-result] {"status":"PASS","reason":"ok","outputs":{}}'
        raise AssertionError("意外任务: " + message[:80])

    monkeypatch.setattr(pytest_flow_case, "_run_agent", _fake_run_agent)
    try:
        with pytest.raises(pytest.fail.Exception, match="1/3 个 task 未通过"):
            pytest_flow_case.test_flow(0)
    finally:
        pytest_flow_case._PLAN = None
        pytest_flow_case._PROJECT = None

    # 三个 task 都被真实执行过（FAIL 不中断、依赖断裂标 SKIP 不拦截独立用例）
    assert seen == ["负向用例", "独立用例"]
    statuses = {}
    for file in sorted(results_dir.glob("*.json")):
        record = __import__("json").loads(file.read_text(encoding="utf-8"))
        statuses[record["title"]] = record["status"]
    assert statuses == {"负向用例": "FAIL", "依赖上游": "SKIP", "独立用例": "PASS"}


def test_flow_retries_once_when_protocol_line_missing(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """首次缺 [task-result] 行 → 整 Task 自动重试一次；重试成功按 PASS 记账。"""
    import json as _json

    results_dir = tmp_path / "task-results"
    task = plan_loader.Task(
        title="协议兜底",
        type=plan_loader.CaseType.API,
        source_id="proto-1",
    )
    pytest_flow_case._PLAN = plan_loader.Plan(
        id="plan-001",
        flows=[plan_loader.Flow(id="flow-001", title="流程", tasks=[task])],
    )
    pytest_flow_case._PROJECT = plan_loader.ProjectBundle(project_dir=tmp_path)
    monkeypatch.setenv("AIQE_RUN_ID", "test-run")
    monkeypatch.setenv("AIQE_SKILLS_DIRS", "[]")
    monkeypatch.setenv("AIQE_TASK_RESULTS_DIR", str(results_dir))
    monkeypatch.setattr(pytest_flow_case, "_close_browser", lambda session, flow_index=0: None)
    calls: list[str] = []

    async def _fake_run_agent(message: str, *args, **kwargs) -> str:
        calls.append(message[:20])
        if len(calls) == 1:
            return "我执行完了，页面正常。"  # 忘了协议行
        return '[task-result] {"status":"PASS","reason":"ok","outputs":{}}'

    monkeypatch.setattr(pytest_flow_case, "_run_agent", _fake_run_agent)
    try:
        pytest_flow_case.test_flow(0)  # 不应 raise：重试成功 = PASS
    finally:
        pytest_flow_case._PLAN = None
        pytest_flow_case._PROJECT = None

    assert len(calls) == 2
    record = __import__("json").loads(next(results_dir.glob("*.json")).read_text(encoding="utf-8"))
    assert record["status"] == "PASS"
    assert record["reason"].startswith("[重试后]")


def test_close_browser_kills_flow_port_process(tmp_path, monkeypatch) -> None:
    """Flow 收尾必须按专用端口杀 detached 浏览器进程，playwright-cli 仅兜底。"""
    import types

    calls: list[list[str]] = []

    def _fake_run(command, **kwargs):
        calls.append(command)
        return type("R", (), {"returncode": 0})()

    # 替换模块引用而非模块属性：patch 全局 subprocess.run 会连 platform 的
    # 内部调用一起截胡，platform.system() 反向依赖它直接炸。
    monkeypatch.setattr(
        pytest_flow_case, "subprocess",
        types.SimpleNamespace(run=_fake_run),
    )
    monkeypatch.setattr(pytest_flow_case, "shutil", types.SimpleNamespace(which=lambda name: None))
    (tmp_path / ".venv-bigbear").mkdir(exist_ok=True)
    monkeypatch.chdir(tmp_path)
    web_cli = (
        tmp_path / ".venv-bigbear"
        / ("Scripts" if __import__("sys").platform == "win32" else "bin")
    )
    web_cli.mkdir()
    (web_cli / "bigbear-web-cli.exe").write_text("", encoding="utf-8")

    pytest_flow_case._close_browser("aiqe-run-0", flow_index=1)

    assert len(calls) == 1
    assert calls[0][-3:] == ["--port", "9310", "kill"]  # 9300 + 1*10
