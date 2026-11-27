---
name: bigbear-chain-ledger
description: 大熊链路状态账本与管道门禁。当会话要跑 API/Web/APP 自动化链路、需要断点续跑、需要校验某步产物（文件存在/YAML 可解析）是否真实齐备、或防止跳步漏步时，必须使用本 Skill。开工先用它 init 建账，每步 check 过门禁再 advance。
---

# bigbear-chain-ledger 链路账本

把三条链的流水线编成带门禁的步骤台账：每步做之前 `start`，做完先 `check` 过门禁，再 `advance`。会话中断后 `show`/`next` 一眼续跑。

---

## 🚦 开工协议（三条链通用，不可跳过）

```bash
LEDGER="{{SKILL_DIR}}/bigbear-chain-ledger/scripts/ledger.py"
PY="<项目根>/.venv-bigbear/Scripts/python.exe"    # 见 bigbear-env-bootstrap

# 1. 建账（已有账幂等续用；换链才加 --reset）
python "$LEDGER" init --chain api --project-dir "<项目根>"

# 2. 每个步骤的固定循环：
python "$LEDGER" start  --step <id>   --project-dir "<项目根>"
#   ... 干这一步的活 ...
python "$LEDGER" check  --step <id>   --project-dir "<项目根>"   # 门禁
python "$LEDGER" advance --step <id> --status done --project-dir "<项目根>" \
  --artifact "<关键产物相对路径>" --note "一句话"
```

`check` 不过就修产物重跑，**禁止 advance 带病步骤**；确需豁免用 `--force`（账本留痕，向用户如实说明）。执行失败如实 `--status failed --note "原因"`。

## 🚦 三条链的步骤与门禁

定义在 `scripts/pipelines/{api,web,app}.json`，可改但要与产物目录约定同步：

| 链 | 步骤序列 |
| --- | --- |
| api | record → doc → case → orchestrate → plan → execute → report |
| web | record → testpoint → case → orchestrate → plan → execute → report |
| app | device-check（无门禁，adb 在线证据写 note） → record → testpoint → case → orchestrate → plan → execute → report |

门禁类型：`artifact`（glob 命中 ≥1 文件）、`yaml`（glob 全部可被 yaml.safe_load 解析，需 venv 里装了 pyyaml）、`any`（备选 pattern 命中其一）。

## 🚦 断点续跑

```bash
python "$LEDGER" show --project-dir "<项目根>"   # 全表 + 下一个待办
python "$LEDGER" next --project-dir "<项目根>"   # 仅下一个待办
```

账本文件按链分文件：`<项目根>/AI-项目状态.<chain>.json`（如 `AI-项目状态.web.json`）。**同一项目根可并存多条链的账本，互不覆写——绝不修改、备份或 --reset 其他链的账本文件**；旧版单文件 `AI-项目状态.json` 由 init 同链时自动收编。多链并存时所有命令都要显式 `--chain`（省略时若多本并存会直接报错，不会猜）。写操作自带文件锁与原子替换，并发安全。从 failed 步骤重跑：修好后 `advance --status done`（先过门禁）。

## 🚦 独立校验（CI / 快速复检）

```bash
python "{{SKILL_DIR}}/bigbear-chain-ledger/scripts/pipeline_check.py" \
  --chain api --step plan --project-dir "<项目根>" --json
```

## 🚦 MCP 工具面（若宿主挂了 bigbear MCP server）

同样的账本与门禁操作也可用 `mcp__bigbear__*` 工具完成（ledger_show / ledger_next / ledger_advance / validate_yaml / render_report），与脚本共用同一实现与状态文件。
