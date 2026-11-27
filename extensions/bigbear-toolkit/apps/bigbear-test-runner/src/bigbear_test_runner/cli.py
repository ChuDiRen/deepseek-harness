"""bigbear-test-runner CLI 入口。

仅做参数解析、.env 加载、装配 plan/项目上下文、转发退出码。
Flow 调度交给 executor.py,agentscope 细节封装在 agent.py。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import subprocess
import sys
import time
import traceback
from pathlib import Path

from dotenv import load_dotenv

from bigbear_test_runner import __version__
from bigbear_test_runner import executor
from bigbear_test_runner import plan_loader

# 2026-09-10 修复:PowerShell pipe / non-TTY 环境下,Python 默认 block-buffered
# stderr 会让异常 traceback 卡在 buffer 里直到进程退出,表现成'立刻回到 prompt
# 但什么都没发生'。强制 line buffering 让每次 print/write 后立刻 flush。
# Python 3.7+ 支持 TextIOWrapper.reconfigure(line_buffering=True)。
try:
    sys.stderr.reconfigure(line_buffering=True)  # type: ignore[attr-defined]
    sys.stdout.reconfigure(line_buffering=True)  # type: ignore[attr-defined]
except (AttributeError, ValueError):
    # reconfigure 在某些环境(被重定向/无控制台)可能 raise ValueError,忽略即可
    pass


def _existing_dir(value: str) -> Path:
    """argparse type:必须是已存在的目录。"""
    p = Path(value)
    if not p.is_dir():
        raise argparse.ArgumentTypeError(f"目录不存在: {value}")
    return p


def _existing_file(value: str) -> Path:
    """argparse type:必须是已存在的文件。"""
    p = Path(value)
    if not p.is_file():
        raise argparse.ArgumentTypeError(f"文件不存在: {value}")
    return p


def _non_empty_string(value: str) -> str:
    """argparse type:非空字符串。空字符串会被拒绝,触发 SystemExit(2)。"""
    if not value or not value.strip():
        raise argparse.ArgumentTypeError("字符串不能为空")
    return value


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="bigbear-test-runner",
        description=(
            "华测 AIQE agent 调度版测试运行 CLI。"
            "读取测试计划 + 关联数据,组装成结构化 prompt,交给 agent 调度执行。"
        ),
    )
    parser.add_argument(
        "--version",
        action="version",
        version=f"%(prog)s {__version__}",
    )
    parser.add_argument(
        "--debug",
        action="store_true",
        help="开启调试日志(agentscope 内部 + 应用层 + 打印组装后 prompt)。",
    )

    # 必需:测试计划定位
    parser.add_argument(
        "--project-dir",
        required=True,
        type=_existing_dir,
        metavar="DIR",
        help=(
            "项目工作目录(含 AI-自动化测试计划 / AI-自动化测试编排 / AI-自动化测试用例"
            " / AI-环境变量 / AI-测试设备中心 / AI-动态函数管理 等子目录)。"
        ),
    )
    parser.add_argument(
        "--plan-id",
        required=True,
        type=_non_empty_string,
        metavar="ID",
        help=(
            "测试计划 ID,对应 <project-dir>/AI-自动化测试计划/<ID>/meta.yaml。"
            "例: plan-20260610182912"
        ),
    )

    # 可选:agent system_prompt 追加(互斥)
    # 不对 --system-prompt 做非空 type 校验:argparse 会在解析 default 时跑一次 type,
    # 会让空字符串默认值被拒。空串 = 不追加是合法状态,在 main() 里做追加判断即可。
    parser.add_argument(
        "--system-prompt",
        default="",
        type=str,
        metavar="TEXT",
        help="追加在代码内固定 system prompt 后面的文本(直接传字符串)。",
    )
    parser.add_argument(
        "--system-prompt-file",
        default=None,
        type=_existing_file,
        metavar="PATH",
        help="从文件读取追加文本(与 --system-prompt 互斥)。",
    )

    # 原有:skill 目录
    parser.add_argument(
        "--skills-dir",
        action="append",
        default=[],
        metavar="PATH",
        help=(
            "Skill 根目录(可重复,可散落在多个位置)。"
            "Agent 会扫描所有指定目录下注册的 skill。"
        ),
    )
    parser.add_argument(
        "--report-dir",
        default=None,
        metavar="PATH",
        help=(
            "报告输出目录。默认写入 "
            "<project-dir>/AI-自动化测试报告/<plan-id>/<时间-运行ID>/。"
        ),
    )

    # 后台执行模式：全量计划动辄几十分钟，同步跑会占死智能体会话回合，
    # 且宿主进程退出会连坐 runner。submit 脱离进程组后台跑，status 查询进度。
    parser.add_argument(
        "--submit",
        action="store_true",
        help=(
            "以后台脱离进程提交本次执行,立即返回(日志与提交清单路径打印到 stdout)。"
            "用 --status 查询进度。"
        ),
    )
    parser.add_argument(
        "--status",
        action="store_true",
        help="查询该计划最近一次运行的进度(不执行),配合 --project-dir/--plan-id 使用。",
    )
    parser.add_argument(
        "--workers",
        default=None,
        type=int,
        metavar="N",
        help="Flow 级并行 worker 数(xdist);设置后覆盖计划的 serial/parallel 策略。",
    )
    return parser


def _report_root(project_dir: Path, plan_id: str) -> Path:
    return project_dir / "AI-自动化测试报告" / plan_id


def _cmd_status(args: argparse.Namespace) -> int:
    """查询计划最近一次运行的进度：run 目录即状态源，零额外状态文件。

    - batch_result.json 存在 → finished（附通过统计）
    - 否则 running/进行中（心跳 = 目录内最新文件 mtime，task-results 计数）
    - 从未运行 → 明确说没跑过
    """
    project_dir = Path(args.project_dir).resolve()
    root = _report_root(project_dir, args.plan_id)
    if not root.is_dir():
        print(f"NO-RUN 该计划从未执行过: {root}")
        return 1
    runs = sorted(p for p in root.iterdir() if p.is_dir())
    if not runs:
        print(f"NO-RUN 报告目录存在但没有运行记录: {root}")
        return 1
    latest = runs[-1]
    print(f"RUN {latest.name}")
    batch = latest / "batch_result.json"
    if batch.exists():
        try:
            data = json.loads(batch.read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            print(f"FINISHED batch_result.json 不可解析: {e}")
            return 0
        passed = failed = 0
        for flow in data.get("flows", []):
            for task in flow.get("tasks", []):
                if str(task.get("status", "")).upper() == "PASS":
                    passed += 1
                else:
                    failed += 1
        print(
            f"FINISHED {passed} PASS / {failed} FAIL（exit_code={data.get('pytest_exit_code')}，"
            f"finished_at={data.get('finished_at')}）"
        )
        print(f"BATCH {batch}")
        return 0
    task_results = latest / "task-results"
    count = len(list(task_results.glob("*.json"))) if task_results.is_dir() else 0
    mtimes = [p.stat().st_mtime for p in latest.rglob("*") if p.is_file()]
    heartbeat = (
        time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(max(mtimes))) if mtimes else "无文件"
    )
    print(f"RUNNING task-results={count} 个；最近活动: {heartbeat}（目录 {latest}）")
    stale_s = time.time() - max(mtimes) if mtimes else None
    if stale_s is not None and stale_s > 900:
        print(f"WARN 最近活动已停滞 {int(stale_s)}s，执行进程可能已死（用日志与进程列表核实）")
    return 0


def _cmd_submit(args: argparse.Namespace, argv: list[str] | None) -> int:
    """把本次执行脱离进程组丢到后台：日志落文件、提交清单落 json、立即返回。"""
    project_dir = Path(args.project_dir).resolve()
    log_dir = _report_root(project_dir, args.plan_id)
    log_dir.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    log_path = log_dir / f"submit-{stamp}.log"
    child_argv = [a for a in (argv if argv is not None else sys.argv[1:]) if a != "--submit"]
    creationflags = 0
    if os.name == "nt":
        creationflags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(
            subprocess, "CREATE_NEW_PROCESS_GROUP", 0
        )
    log_handle = open(log_path, "ab")  # noqa: SIM115 - 句柄交给子进程继承后本进程即可关闭
    try:
        proc = subprocess.Popen(
            [sys.executable, "-m", "bigbear_test_runner", *child_argv],
            stdout=log_handle,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            creationflags=creationflags,
            start_new_session=(os.name != "nt"),
            cwd=str(project_dir),
        )
    finally:
        log_handle.close()
    manifest = {
        "pid": proc.pid,
        "plan_id": args.plan_id,
        "log": str(log_path),
        "started_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "command": " ".join(child_argv),
    }
    (log_dir / "submit.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(
        json.dumps(
            {
                "submitted": True,
                "pid": proc.pid,
                "log": str(log_path),
                "status_hint": f"bigbear-test-runner --status --project-dir {project_dir} --plan-id {args.plan_id}",
            },
            ensure_ascii=False,
        )
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.submit and args.status:
        print("error: --submit 与 --status 互斥", file=sys.stderr)
        return 2
    if args.status:
        return _cmd_status(args)

    loaded = _load_cwd_env()
    if loaded:
        print(f"[debug] .env loaded: {loaded}", file=sys.stderr) if args.debug else None

    # 互斥校验
    if args.system_prompt and args.system_prompt_file:
        print(
            "error: --system-prompt 与 --system-prompt-file 互斥,只能选一个",
            file=sys.stderr,
        )
        return 2

    # 读取追加 system_prompt(任一形式)
    extra_system_prompt = args.system_prompt
    if args.system_prompt_file:
        try:
            extra_system_prompt = Path(args.system_prompt_file).read_text(encoding="utf-8")
        except OSError as e:
            print(f"error: 读取 system-prompt-file 失败: {e}", file=sys.stderr)
            return 2

    # 加载 plan + 项目上下文
    project_dir = Path(args.project_dir).resolve()
    try:
        plan, project = plan_loader.load_plan(args.plan_id, project_dir)
    except plan_loader.PlanLoadError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2

    if args.debug:
        print(
            f"[cli] loaded plan={plan.id!r} flows={len(plan.flows)} "
            f"tasks={sum(len(f.tasks) for f in plan.flows)} "
            f"env={'yes' if project.env else 'no'} "
            f"devices={len(project.devices)} "
            f"dynamic_functions={len(project.dynamic_functions)}",
            file=sys.stderr,
        )
        print(
            f"[cli] project_dir={project_dir} (exists={project_dir.is_dir()})",
            file=sys.stderr,
        )
        print(
            f"[cli] plan.name={plan.name!r} strategy={plan.strategy.value!r} "
            f"env_key={plan.environment_key!r}",
            file=sys.stderr,
        )
        for index, flow in enumerate(plan.flows):
            task_summary = ", ".join(
                f"{t.type.value}:{t.source_id}" for t in flow.tasks
            )
            print(
                f"[cli]   flow[{index}] id={flow.id!r} title={flow.title!r} "
                f"tasks=[{task_summary}]",
                file=sys.stderr,
            )
        print(
            f"[cli] extra_system_prompt={len(extra_system_prompt)} chars",
            file=sys.stderr,
        )
        print(
            f"[cli] skills_dirs={args.skills_dir}",
            file=sys.stderr,
        )
        final_report_dir = (
            Path(args.report_dir) if args.report_dir else None
        )
        print(
            f"[cli] report_dir={final_report_dir}",
            file=sys.stderr,
        )

    try:
        if args.submit:
            return _cmd_submit(args, argv)
        return asyncio.run(
            executor.execute_plan(
                plan,
                project,
                extra_system_prompt=extra_system_prompt,
                debug=args.debug,
                skills_dirs=args.skills_dir,
                report_dir=Path(args.report_dir) if args.report_dir else None,
                workers=args.workers,
            ),
        )
    except executor.ExecutionError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print("Interrupted", file=sys.stderr)
        return 130
    except Exception as e:  # pylint: disable=broad-exception-caught
        # 2026-09-10 修复:之前未捕获的 Exception 让 CLI 静默退出,
        # 用户看不到任何错误信息。现在打印 traceback,保留退出码 2。
        print(
            f"error: {type(e).__name__}: {e}",
            file=sys.stderr,
        )
        traceback.print_exc(file=sys.stderr)
        return 2


def _load_cwd_env() -> Path | None:
    """仅加载执行命令时当前工作目录下的 .env,与 bigbear-test-runner 保持一致。"""
    env_path = Path.cwd() / ".env"
    if not env_path.is_file():
        return None
    load_dotenv(dotenv_path=env_path, override=False)
    return env_path


if __name__ == "__main__":
    raise SystemExit(main())
