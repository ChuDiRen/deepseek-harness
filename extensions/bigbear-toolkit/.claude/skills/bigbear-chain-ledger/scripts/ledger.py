#!/usr/bin/env python
"""大熊链路状态账本：把 采集→分析→用例→编排→计划→执行→报告 编成带门禁的步骤台账。

状态文件按链分文件：`<项目根>/AI-项目状态.<chain>.json`（如 AI-项目状态.api.json）。
同项目根可并存多条链的账本，互不覆写——单文件混账曾被两条链并发写穿，这是根因修复。
旧版单文件 `AI-项目状态.json` 在 init 同链账本时自动收编（改名迁移）。
写操作走 lock 文件（O_EXCL，60s 视为死锁强拆）+ 临时文件原子替换。

管道定义：本技能 scripts/pipelines/<chain>.json，声明每步的产物门禁。

子命令：
  init   --chain api|web|app --project-dir <dir> [--reset]   建账（已有账幂等续用）
  show   --project-dir <dir> [--chain <链>]                    打印全表
  next   --project-dir <dir> [--chain <链>]                    打印下一个待办步骤
  start  --step <id> --project-dir <dir> [--chain <链>]        标记步骤进行中
  check  --step <id> --project-dir <dir> [--chain <链>] [--json]  跑该步产物门禁
  advance --step <id> --project-dir <dir> --status done|failed [--chain <链>]
              [--artifact <路径>]... [--note <文本>] [--force]  推进步骤
          推进到 done 必须先过 check 门禁（--force 显式豁免并留痕）。
          --chain 省略时：仅有一份链账本就用它；多链并存则要求显式 --chain。

退出码：0 成功；2 门禁未过或参数/状态错误（stdout/stderr 给诊断）。
"""
from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import sys
import time
from contextlib import contextmanager
from pathlib import Path

STATE_NAME = "AI-项目状态.json"  # 旧版单文件；仅作收编来源与兼容读取
PIPELINES_DIR = Path(__file__).resolve().parent / "pipelines"
CHAINS = ("api", "web", "app")
STATUSES = ("pending", "running", "done", "failed")
LOCK_STALE_S = 60  # lock 文件超过此时长视为残留死锁，强拆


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


def _chain_state_path(project: Path, chain: str) -> Path:
    return project / f"AI-项目状态.{chain}.json"


def _resolve_state_path(project: Path, chain: str | None) -> Path:
    """定位要操作的账本文件。

    显式 --chain 直接定位；省略时按序兜底：旧版单文件 → 唯一链文件 →
    多链并存报错要求显式 --chain（绝不静默猜，猜错就是又一次混账）。
    """
    if chain:
        return _chain_state_path(project, chain)
    legacy = project / STATE_NAME
    if legacy.exists():
        return legacy
    chain_files = sorted(project.glob("AI-项目状态.*.json"))
    if len(chain_files) == 1:
        return chain_files[0]
    if len(chain_files) > 1:
        names = ", ".join(p.name for p in chain_files)
        raise SystemExit(
            _fail(f"项目里有多份链账本（{names}），请用 --chain 指明要操作哪条链")
        )
    raise SystemExit(_fail(f"账本不存在: {project / ('AI-项目状态.<chain>.json')}，先运行 init"))


def _load_state(project: Path, chain: str | None) -> dict:
    path = _resolve_state_path(project, chain)
    if not path.exists():
        raise SystemExit(_fail(f"账本不存在: {path}，先运行 init"))
    return json.loads(path.read_text(encoding="utf-8"))


def _save_state(state_path: Path, state: dict) -> None:
    """加锁 + 临时文件原子替换；并发写同一账本时后到者等待而非覆写。

    写成功后自动投影协调文件——协调状态是账本的机械投影，不依赖模型自觉。
    投影失败不回滚账本（协调文件是便利读视图，下次写操作会重试同步）。
    """
    state["updated_at"] = _now()
    with _state_lock(state_path):
        tmp = state_path.with_suffix(state_path.suffix + ".tmp")
        tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, state_path)
    try:
        sync_coordination_file(state_path, state)
    except OSError as error:
        print(f"⚠ 协调文件同步失败（不影响账本）: {error}", file=sys.stderr)


@contextmanager
def _state_lock(state_path: Path):
    """O_EXCL 抢锁；拿不到就等，超过 60s 的锁文件按死锁强拆。"""
    lock = state_path.with_suffix(state_path.suffix + ".lock")
    deadline = time.monotonic() + 10.0
    fd: int | None = None
    while fd is None:
        try:
            fd = os.open(str(lock), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            try:
                if time.time() - lock.stat().st_mtime > LOCK_STALE_S:
                    lock.unlink(missing_ok=True)
                    continue
            except FileNotFoundError:
                continue
            if time.monotonic() > deadline:
                raise SystemExit(_fail(f"账本锁被占用超 10s: {lock}（持锁进程可能仍在写）"))
            time.sleep(0.05)
    try:
        yield
    finally:
        os.close(fd)
        lock.unlink(missing_ok=True)


def _step(state: dict, step_id: str) -> dict:
    for step in state["steps"]:
        if step["id"] == step_id:
            return step
    raise SystemExit(_fail(f"账本里没有步骤 {step_id!r}（可用: {', '.join(s['id'] for s in state['steps'])}）"))


def _first_pending(state: dict) -> dict | None:
    # failed 也是待办（待修复）：门禁修好后可对它重新 advance，否则失败步骤
    # 会被 next 跳过、又被 advance 的按序校验拒绝，永远卡死。
    for step in state["steps"]:
        if step["status"] in ("pending", "running", "failed"):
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


# ------------------------------------------------- coordination projection


def sync_coordination_file(path: Path, state: dict) -> None:
    """把账本状态投影为协调文件 `AI-协调.<chain>.json`（每次写账本后自动同步）。

    协调方（用户/脚本/其他智能体）只读这个文件即可掌握进度、写 `directive`
    下达决策；模型忘了手写收尾状态也无所谓——这里是机械投影，单一事实源
    始终是账本本身。写字段与 personas 约定一致：
    updated_at / chain / current_step / status / artifacts / blockers /
    next_action / directive（保留调用方已写的 directive 不覆盖）。
    """
    coord_path = path.parent / f"AI-协调.{state['chain']}.json"
    previous: dict = {}
    if coord_path.exists():
        try:
            loaded = json.loads(coord_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                previous = loaded
        except (OSError, ValueError):
            previous = {}

    pending = _first_pending(state)
    failed = [s for s in state["steps"] if s.get("status") == "failed"]
    artifacts = [
        artifact
        for step in state["steps"]
        if step.get("status") == "done"
        for artifact in step.get("artifacts", [])
    ]
    if pending is None:
        current_step, status = "all-done", "done"
        next_action = "无（全部步骤完成）"
    else:
        current_step = pending["id"]
        status = "blocked" if failed else "running"
        next_action = f"推进 {pending['id']}（{pending['name']}）"
    coordination = {
        "updated_at": _now(),
        "chain": state["chain"],
        "project_dir": state.get("project_dir", ""),
        "current_step": current_step,
        "status": status,
        "artifacts": artifacts,
        "blockers": [
            f"{step['id']}: {step.get('note', '')}".strip() for step in failed
        ],
        "next_action": next_action,
        "directive": previous.get("directive", ""),
    }
    tmp = coord_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(coordination, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    # Windows 上目标文件可能被并发读取方短暂共享冲突（实测 WinError 5），
    # 短退避重试三次；仍失败由调用方兜底（账本不受影响）。
    last_error: OSError | None = None
    for attempt in range(3):
        try:
            os.replace(tmp, coord_path)
            return
        except OSError as error:
            last_error = error
            time.sleep(0.2 * (attempt + 1))
    raise last_error if last_error is not None else OSError("协调文件替换失败")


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
    path = _chain_state_path(project, args.chain)
    legacy = project / STATE_NAME
    if not path.exists() and not args.reset and legacy.exists():
        try:
            old = json.loads(legacy.read_text(encoding="utf-8"))
        except Exception:
            old = None
        if isinstance(old, dict) and old.get("chain") == args.chain:
            # 旧版单文件且同链：收编改名，保留全部进度与产物登记。
            os.replace(legacy, path)
            print(f"已收编旧版单文件账本 → {path.name}")
    if path.exists() and not args.reset:
        state = json.loads(path.read_text(encoding="utf-8"))
        if state.get("chain") != args.chain:
            return _fail(f"{path.name} 属于 {state.get('chain')} 链，与 --chain {args.chain} 不一致（换链请 --reset）")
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
    _save_state(path, state)
    print(f"账本已建：{path}（chain={args.chain}，{len(state['steps'])} 步）")
    return cmd_next(args)


def cmd_show(args: argparse.Namespace) -> int:
    project = Path(args.project_dir).resolve()
    state = _load_state(project, getattr(args, "chain", None))
    # 只读命令同样保证协调文件存在（回合合同每回合先 show/next，这里是最早的投影点）。
    try:
        sync_coordination_file(_resolve_state_path(project, getattr(args, "chain", None)), state)
    except OSError as error:
        print(f"⚠ 协调文件同步失败（不影响查询）: {error}", file=sys.stderr)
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
    project = Path(args.project_dir).resolve()
    state = _load_state(project, getattr(args, "chain", None))
    # 与 cmd_show 同理：只读查询也保证协调投影存在。
    try:
        sync_coordination_file(_resolve_state_path(project, getattr(args, "chain", None)), state)
    except OSError as error:
        print(f"⚠ 协调文件同步失败（不影响查询）: {error}", file=sys.stderr)
    pending = _first_pending(state)
    if pending is None:
        print("NEXT 全部步骤已完成")
        return 0
    print(f"NEXT {pending['id']} {pending['name']}")
    return 0


def cmd_start(args: argparse.Namespace) -> int:
    project = Path(args.project_dir).resolve()
    path = _resolve_state_path(project, getattr(args, "chain", None))
    state = json.loads(path.read_text(encoding="utf-8"))
    _ensure_in_order(state, args.step)
    step = _step(state, args.step)
    if step["status"] == "running":
        print(f"步骤 {args.step} 已在进行中，续用")
        return 0
    step["status"] = "running"
    step["started_at"] = _now()
    _save_state(path, state)
    print(f"步骤 {args.step} 开始：{step['name']}")
    return 0


def cmd_check(args: argparse.Namespace) -> int:
    project = Path(args.project_dir).resolve()
    state = _load_state(project, getattr(args, "chain", None))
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
    path = _resolve_state_path(project, getattr(args, "chain", None))
    state = json.loads(path.read_text(encoding="utf-8"))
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
    _save_state(path, state)
    print(f"步骤 {args.step} → {args.status}")
    return cmd_next(args)


def main() -> int:
    parser = argparse.ArgumentParser(description="大熊链路状态账本")
    sub = parser.add_subparsers(dest="command", required=True)

    def add(name: str, **kwargs) -> argparse.ArgumentParser:
        p = sub.add_parser(name, **kwargs)
        p.add_argument("--project-dir", default=".", help="项目根")
        return p

    def with_chain(p: argparse.ArgumentParser) -> argparse.ArgumentParser:
        p.add_argument("--chain", choices=CHAINS, default=None, help="链；多链账本并存时必填，省略则自动定位唯一账本")
        return p

    init = add("init", help="建账（幂等）")
    init.add_argument("--chain", required=True, choices=CHAINS)
    init.add_argument("--reset", action="store_true", help="覆盖已有账本重开")
    init.set_defaults(func=cmd_init)

    with_chain(add("show", help="打印全表")).set_defaults(func=cmd_show)
    with_chain(add("next", help="打印下一个待办")).set_defaults(func=cmd_next)

    start = with_chain(add("start", help="标记步骤进行中"))
    start.add_argument("--step", required=True)
    start.set_defaults(func=cmd_start)

    check = with_chain(add("check", help="跑步骤产物门禁"))
    check.add_argument("--step", required=True)
    check.add_argument("--json", action="store_true")
    check.set_defaults(func=cmd_check)

    advance = with_chain(add("advance", help="推进步骤"))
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
