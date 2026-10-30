#!/usr/bin/env python
"""大熊链路状态账本：把 采集→分析→用例→编排→计划→执行→报告 编成带门禁的步骤台账。

状态文件：`<项目根>/AI-项目状态.json`（JSON，stdlib 读写）。
管道定义：本技能 scripts/pipelines/<chain>.json，声明每步的产物门禁。

子命令：
  init   --chain api|web|app --project-dir <dir> [--reset]   建账（已有账幂等续用）
  show   --project-dir <dir>                                  打印全表
  next   --project-dir <dir>                                  打印下一个待办步骤
  start  --step <id> --project-dir <dir>                      标记步骤进行中
  check  --step <id> --project-dir <dir> [--json]             跑该步产物门禁
  advance --step <id> --project-dir <dir> --status done|failed
              [--artifact <路径>]... [--note <文本>] [--force]  推进步骤
          推进到 done 必须先过 check 门禁（--force 显式豁免并留痕）。

退出码：0 成功；2 门禁未过或参数/状态错误（stdout/stderr 给诊断）。
"""
from __future__ import annotations

import argparse
import datetime as _dt
import json
import sys
from pathlib import Path

STATE_NAME = "AI-项目状态.json"
PIPELINES_DIR = Path(__file__).resolve().parent / "pipelines"
CHAINS = ("api", "web", "app")
STATUSES = ("pending", "running", "done", "failed")


def _now() -> str:
    return _dt.datetime.now().astimezone().isoformat(timespec="seconds")


def _fail(message: str, code: int = 2) -> int:
    print(f"✗ {message}", file=sys.stderr)
    return code


def _load_pipeline(chain: str) -> dict:
    path = PIPELINES_DIR / f"{chain}.json"
    if not path.exists():
        raise SystemExit(_fail(f"管道定义不存在: {path}（chain 只支持 {', '.join(CHAINS)}）"))
    return json.loads(path.read_text(encoding="utf-8"))


def _state_path(project: Path) -> Path:
    return project / STATE_NAME


def _load_state(project: Path) -> dict:
    path = _state_path(project)
    if not path.exists():
        raise SystemExit(_fail(f"账本不存在: {path}，先运行 init"))
    return json.loads(path.read_text(encoding="utf-8"))


def _save_state(project: Path, state: dict) -> None:
    state["updated_at"] = _now()
    _state_path(project).write_text(
        json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def _step(state: dict, step_id: str) -> dict:
    for step in state["steps"]:
        if step["id"] == step_id:
            return step
    raise SystemExit(_fail(f"账本里没有步骤 {step_id!r}（可用: {', '.join(s['id'] for s in state['steps'])}）"))


def _first_pending(state: dict) -> dict | None:
    for step in state["steps"]:
        if step["status"] in ("pending", "running"):
            return step
    return None


def _ensure_in_order(state: dict, step_id: str) -> None:
    """只允许推进第一个未完成步骤，防跳步。"""
    pending = _first_pending(state)
    if pending is None:
        raise SystemExit(_fail("全部步骤已完成，没有可推进的步骤"))
    if pending["id"] != step_id:
        raise SystemExit(
            _fail(f"步骤必须按序推进：下一个待办是 {pending['id']!r}，不是 {step_id!r}")
        )


# ---------------------------------------------------------------- gates


def _expand(project: Path, pattern: str) -> list[Path]:
    return sorted(p for p in project.glob(pattern) if p.is_file())


def _check_yaml(project: Path, pattern: str) -> tuple[list[str], list[str]]:
    """返回 (通过的相对路径, 诊断列表)；YAML 不可解析即诊断。"""
    try:
        import yaml  # 延迟导入：缺失时给出自举指引
    except ImportError:
        return [], [
            "未安装 PyYAML，无法校验 YAML 产物；"
            "先跑 bigbear-env-bootstrap，或 "
            f"{project / '.venv-bigbear' / 'Scripts' / 'python.exe'} -m pip install pyyaml"
        ]
    problems: list[str] = []
    passed: list[str] = []
    for file in _expand(project, pattern):
        try:
            yaml.safe_load(file.read_text(encoding="utf-8"))
            passed.append(str(file.relative_to(project)))
        except Exception as exc:  # noqa: BLE001 - 逐文件收集解析诊断
            problems.append(f"YAML 解析失败 {file.relative_to(project)}: {str(exc)[:300]}")
    return passed, problems


def check_gates(project: Path, step: dict) -> tuple[list[str], list[str]]:
    """跑一个步骤的产物门禁，返回 (证据相对路径, 诊断)。门禁为空视为通过。"""
    passed: list[str] = []
    problems: list[str] = []
    for gate in step.get("gates", []):
        kind = gate.get("type")
        if kind == "artifact":
            matched = _expand(project, gate["pattern"])
            if matched:
                passed.extend(str(m.relative_to(project)) for m in matched[:20])
            else:
                problems.append(f"门禁未满足：没有任何文件匹配 {gate['pattern']}")
        elif kind == "yaml":
            ok, bad = _check_yaml(project, gate["pattern"])
            passed.extend(ok[:20])
            problems.extend(bad)
            if not ok and not bad:
                problems.append(f"门禁未满足：没有任何 YAML 匹配 {gate['pattern']}")
        elif kind == "any":
            alternatives = gate.get("patterns", [])
            hits: list[str] = []
            for pattern in alternatives:
                hits.extend(str(m.relative_to(project)) for m in _expand(project, pattern))
                if hits:
                    break
            if hits:
                passed.extend(hits[:20])
            else:
                problems.append(f"门禁未满足：{alternatives} 一个都没匹配到")
        else:
            problems.append(f"未知门禁类型: {kind!r}")
    return passed, problems


# ---------------------------------------------------------------- commands


def cmd_init(args: argparse.Namespace) -> int:
    project = Path(args.project_dir).resolve()
    pipeline = _load_pipeline(args.chain)
    path = _state_path(project)
    if path.exists() and not args.reset:
        state = json.loads(path.read_text(encoding="utf-8"))
        if state.get("chain") != args.chain:
            return _fail(f"已有账本属于 {state.get('chain')} 链，与 --chain {args.chain} 不一致（换链请 --reset）")
        print(f"账本已存在，续用：{path}")
        return cmd_next(args)
    now = _now()
    state = {
        "version": 1,
        "chain": args.chain,
        "title": pipeline.get("title", args.chain),
        "project_dir": str(project),
        "created_at": now,
        "updated_at": now,
        "steps": [
            {"id": s["id"], "name": s["name"], "status": "pending", "artifacts": [], "note": ""}
            for s in pipeline["steps"]
        ],
    }
    _save_state(project, state)
    print(f"账本已建：{path}（chain={args.chain}，{len(state['steps'])} 步）")
    return cmd_next(args)


def cmd_show(args: argparse.Namespace) -> int:
    state = _load_state(Path(args.project_dir).resolve())
    print(f"链路：{state.get('title', state['chain'])}  项目：{state['project_dir']}")
    marks = {"pending": "·", "running": "▶", "done": "✓", "failed": "✗"}
    for index, step in enumerate(state["steps"], 1):
        line = f"  {index:>2}. {marks.get(step['status'], '?')} [{step['status']:<7}] {step['id']:<12} {step['name']}"
        if step.get("artifacts"):
            line += f"  产物 {len(step['artifacts'])} 项"
        if step.get("note"):
            line += f"  注：{step['note']}"
        print(line)
    pending = _first_pending(state)
    print(f"下一个待办：{pending['id'] if pending else '（全部完成）'}")
    return 0


def cmd_next(args: argparse.Namespace) -> int:
    state = _load_state(Path(args.project_dir).resolve())
    pending = _first_pending(state)
    if pending is None:
        print("NEXT 全部步骤已完成")
        return 0
    print(f"NEXT {pending['id']} {pending['name']}")
    return 0


def cmd_start(args: argparse.Namespace) -> int:
    project = Path(args.project_dir).resolve()
    state = _load_state(project)
    _ensure_in_order(state, args.step)
    step = _step(state, args.step)
    if step["status"] == "running":
        print(f"步骤 {args.step} 已在进行中，续用")
        return 0
    step["status"] = "running"
    step["started_at"] = _now()
    _save_state(project, state)
    print(f"步骤 {args.step} 开始：{step['name']}")
    return 0


def cmd_check(args: argparse.Namespace) -> int:
    project = Path(args.project_dir).resolve()
    state = _load_state(project)
    step = _step(state, args.step)
    pipeline = _load_pipeline(state["chain"])
    definition = next((s for s in pipeline["steps"] if s["id"] == args.step), None)
    if definition is None:
        return _fail(f"管道定义缺少步骤 {args.step!r}")
    evidence, problems = check_gates(project, {**definition, **{k: v for k, v in step.items() if k == "gates"}})
    if args.json:
        print(json.dumps({"ok": not problems, "evidence": evidence, "problems": problems}, ensure_ascii=False))
    if problems:
        for line in problems:
            print(f"✗ {line}", file=sys.stderr)
        return 2
    for line in evidence:
        print(f"✓ {line}")
    print(f"门禁通过：{args.step}")
    return 0


def cmd_advance(args: argparse.Namespace) -> int:
    project = Path(args.project_dir).resolve()
    state = _load_state(project)
    _ensure_in_order(state, args.step)
    step = _step(state, args.step)
    if args.status == "done":
        pipeline = _load_pipeline(state["chain"])
        definition = next((s for s in pipeline["steps"] if s["id"] == args.step), None)
        if definition is None:
            return _fail(f"管道定义缺少步骤 {args.step!r}")
        _, problems = check_gates(project, definition)
        if problems and not args.force:
            for line in problems:
                print(f"✗ {line}", file=sys.stderr)
            print("✗ 门禁未过，拒绝推进；修好产物后重试，或确认豁免时加 --force 留痕", file=sys.stderr)
            return 2
    step["status"] = args.status
    step["finished_at"] = _now()
    for artifact in args.artifact or []:
        if artifact not in step["artifacts"]:
            step["artifacts"].append(artifact)
    if args.force:
        step["note"] = (step.get("note", "") + " [force]" ).strip()
    if args.note:
        step["note"] = (step.get("note", "") + " " + args.note).strip()
    _save_state(project, state)
    print(f"步骤 {args.step} → {args.status}")
    return cmd_next(args)


def main() -> int:
    parser = argparse.ArgumentParser(description="大熊链路状态账本")
    sub = parser.add_subparsers(dest="command", required=True)

    def add(name: str, **kwargs) -> argparse.ArgumentParser:
        p = sub.add_parser(name, **kwargs)
        p.add_argument("--project-dir", default=".", help="项目根")
        return p

    init = add("init", help="建账（幂等）")
    init.add_argument("--chain", required=True, choices=CHAINS)
    init.add_argument("--reset", action="store_true", help="覆盖已有账本重开")
    init.set_defaults(func=cmd_init)

    add("show", help="打印全表").set_defaults(func=cmd_show)
    add("next", help="打印下一个待办").set_defaults(func=cmd_next)

    start = add("start", help="标记步骤进行中")
    start.add_argument("--step", required=True)
    start.set_defaults(func=cmd_start)

    check = add("check", help="跑步骤产物门禁")
    check.add_argument("--step", required=True)
    check.add_argument("--json", action="store_true")
    check.set_defaults(func=cmd_check)

    advance = add("advance", help="推进步骤")
    advance.add_argument("--step", required=True)
    advance.add_argument("--status", required=True, choices=("done", "failed"))
    advance.add_argument("--artifact", action="append", help="登记产物路径（可多次）")
    advance.add_argument("--note", default="", help="备注")
    advance.add_argument("--force", action="store_true", help="豁免门禁（留痕）")
    advance.set_defaults(func=cmd_advance)

    args = parser.parse_args()
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())
