---
name: bigbear-env-bootstrap
description: 大熊工具箱工作区环境自举。当会话要在沙箱里跑 bigbear 链路（录制/用例/编排/执行/报告）、需要创建 .venv-bigbear、安装工具箱 CLI、装 Playwright 浏览器内核、或把 DSH_BIGBEAR_ 网关别名映射进项目 .env 时，必须使用本 Skill。幂等可重复执行。
---

# bigbear-env-bootstrap 环境自举

一条命令把工作区配到可跑链路的状态，全部幂等，重复执行安全。

---

## 🚦 何时运行

满足任一条件就先跑它，再继续链路工作：

- 工作区没有 `.venv-bigbear`
- 需要的 bigbear CLI（如 `bigbear-test-runner`、`bigbear-android-cli`）不在 venv 里
- Web 链需要 Playwright 浏览器内核
- `bigbear-test-runner` 报"缺少环境变量 AGENT_AI_API_KEY"

## 🚦 运行方式

脚本路径相对本技能目录：`{{SKILL_DIR}}/bigbear-env-bootstrap/scripts/provision.py`。

```bash
# API 链：venv + mitmproxy 录制 CLI + 测试执行器
python "{{SKILL_DIR}}/bigbear-env-bootstrap/scripts/provision.py" \
  --project-dir "<项目根>" --apps "mitmproxy-record,test-runner"

# Web 链：venv + web 录制/驱动 CLI + 浏览器内核
python "{{SKILL_DIR}}/bigbear-env-bootstrap/scripts/provision.py" \
  --project-dir "<项目根>" --apps "web-record,web-cli,test-runner" --playwright

# APP 链：venv + 设备录制/安卓驱动 CLI + 测试执行器
python "{{SKILL_DIR}}/bigbear-env-bootstrap/scripts/provision.py" \
  --project-dir "<项目根>" --apps "device-record,android-cli,test-runner"
```

`--apps` 可选值：`test-runner` / `web-cli` / `web-record` / `mitmproxy-record` / `android-cli` / `device-record`。

## 🚦 它做什么（每步幂等）

| 步骤 | 行为 |
| --- | --- |
| venv | 缺则创建 `<项目根>/.venv-bigbear`，有则复用；后续一切 pip 都走它 |
| pip | 先 `pip install --upgrade pip` |
| apps | 每个 app 先 `pip show` 探测，缺了才 `pip install -e <工具箱 apps/<名>>` |
| playwright | `--playwright` 时设 `PLAYWRIGHT_BROWSERS_PATH=<项目根>/.playwright-browsers` 再装 chromium；此后所有 playwright 调用都必须带同一环境变量 |
| curlrc | 写 `<项目根>/.curlrc`（`ssl-revoke-best-effort`，绕过 schannel 吊销检查） |
| 键映射 | `DSH_BIGBEAR_AGENT_AI_API_KEY` 存在且项目 `.env` 缺 `AGENT_AI_API_KEY` 时补写（bigbear-test-runner 的 executor 只认明文名） |

## 🚦 沙箱铁律

- 禁止向系统/用户环境 `pip install`；一切安装只进 `.venv-bigbear`。
- pip 超时（240s）脚本会杀进程树再用 `pip show` 复核——**pip 收尾卡死不等于失败**，以 `pip show` 结果为准。
- 脚本退出码 2 = 某步失败，stderr 有诊断、stdout 末行有 JSON（`--json` 时）；此时如实向用户报告，不要绕过自举继续链路。

## 🚦 运行后核验

```bash
"<项目根>/.venv-bigbear/Scripts/python.exe" -m pip show bigbear-test-runner   # Windows
test -f "<项目根>/.env" && grep -c "AGENT_AI_API_KEY" "<项目根>/.env"
```

venv 命令行工具全路径约定：`<项目根>/.venv-bigbear/Scripts/<命令>`（Windows）。
