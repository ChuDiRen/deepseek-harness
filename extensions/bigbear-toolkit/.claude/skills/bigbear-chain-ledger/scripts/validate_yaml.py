#!/usr/bin/env python
"""独立 YAML 产物校验：对任意 glob 逐个 yaml.safe_load，全部通过才算过。

用法：
  python validate_yaml.py --project-dir <项目根> --pattern "AI-自动化测试计划/*/meta.yaml" [--json]
退出码：0 全部通过；2 有解析失败或零匹配。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ledger import _check_yaml  # noqa: E402  复用同一 YAML 校验实现


def main() -> int:
    parser = argparse.ArgumentParser(description="YAML 产物批量校验")
    parser.add_argument("--project-dir", default=".")
    parser.add_argument("--pattern", required=True, help="相对项目根的 glob，如 AI-自动化测试用例/api/**/*.yaml")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    project = Path(args.project_dir).resolve()
    passed, problems = _check_yaml(project, args.pattern)
    if args.json:
        print(json.dumps({"ok": not problems, "passed": passed, "problems": problems}, ensure_ascii=False))
    if problems:
        for line in problems:
            print(f"✗ {line}", file=sys.stderr)
        return 2
    for line in passed:
        print(f"✓ {line}")
    print(f"YAML 校验通过：{args.pattern}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
