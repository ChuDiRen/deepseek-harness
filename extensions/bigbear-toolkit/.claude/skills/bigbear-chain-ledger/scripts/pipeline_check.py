#!/usr/bin/env python
"""独立管道门禁校验器：不碰账本，只按管道定义校验某一步的产物。

供 CI / MCP 工具 / 会话快速复检使用。账本推进仍应走 ledger.py advance（它内部
复用同一套门禁逻辑）。

用法：
  python pipeline_check.py --chain api --step plan --project-dir <项目根> [--json]
退出码：0 通过；2 未通过。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ledger import _load_pipeline, check_gates  # noqa: E402  复用同一门禁实现


def main() -> int:
    parser = argparse.ArgumentParser(description="大熊管道步骤门禁校验")
    parser.add_argument("--chain", required=True, choices=("api", "web", "app"))
    parser.add_argument("--step", required=True)
    parser.add_argument("--project-dir", default=".")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    project = Path(args.project_dir).resolve()
    pipeline = _load_pipeline(args.chain)
    definition = next((s for s in pipeline["steps"] if s["id"] == args.step), None)
    if definition is None:
        message = f"管道 {args.chain} 里没有步骤 {args.step!r}"
        if args.json:
            print(json.dumps({"ok": False, "problems": [message], "evidence": []}, ensure_ascii=False))
        print(f"✗ {message}", file=sys.stderr)
        return 2

    evidence, problems = check_gates(project, definition)
    if args.json:
        print(json.dumps({"ok": not problems, "evidence": evidence, "problems": problems}, ensure_ascii=False))
    if problems:
        for line in problems:
            print(f"✗ {line}", file=sys.stderr)
        return 2
    for line in evidence:
        print(f"✓ {line}")
    print(f"门禁通过：{args.chain}/{args.step}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
