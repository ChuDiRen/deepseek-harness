---
name: bigbear-env-bootstrap
description: 大熊工具箱工作区环境自举。当会话要在沙箱里跑 bigbear 链路（录制/用例/编排/执行/报告）、需要创建 .venv-bigbear、安装工具箱 CLI、装 Playwright 浏览器内核、或把 DSH_BIGBEAR_ 网关别名映射进项目 .env 时，必须使用本 Skill。幂等可重复执行。
---

# bigbear-env-bootstrap 环境自举

一条命令把工作区配到可跑链路的状态。**快路径**：首次 provisioning 成功后写标记 `.venv-bigbear/.bigbear-provisioned.json`，同工作区再跑时只做毫秒级文件判断直接通过，不发网络请求、不占会话回合。全部幂等，重复执行安全。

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
| 快路径 | 标记存在且覆盖本次 `--apps`/`--playwright` 请求 → 秒过返回，不执行下表任何步骤；旧版标记缺环境清单时纯文件操作补写 |
| venv | 缺则创建 `<项目根>/.venv-bigbear`，有则复用；pip 自升级只在新建时做一次 |
| apps | 每个 app 先 `pip show` 探测，缺了才 `pip install -e`；**工具箱源码目录只读（沙箱）时自动把 app 源码拷进 `<项目根>/.bigbear-toolkit` 从副本安装**，不再撞墙 |
| playwright | 三级降级全落工作区：① `<项目根>/.playwright-browsers` 已有 chromium 直接复用；② `playwright install` 下载；③ 下载失败/超时则从本机 playwright 缓存（ms-playwright 等）拷贝。pip 一律 `--no-cache-dir`（沙箱下 pip HTTP 缓存会挂死） |
| curlrc | 写 `<项目根>/.curlrc`（`ssl-revoke-best-effort`，绕过 schannel 吊销检查） |
| 键映射 | 已注入的 `DSH_BIGBEAR_*` 别名逐个落进项目 `.env` 明文名（已有键不覆盖） |
| 标记+清单 | 成功后写 `.venv-bigbear/.bigbear-provisioned.json`：apps 清单 + playwright + **env 环境清单**（python / playwright_browsers / chromium 确定性路径）。链路后续步骤从清单读路径，不现场探测 |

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

## 🚦 Web 链附加：执行前先体检

Web 链 execute 步开工前先跑一次浏览器体检，环境问题一次看完（浏览器通道/网关配置/CDP 端口/实启验证）：

```bash
"<项目根>/.venv-bigbear/Scripts/bigbear-web-cli.exe" --port <端口> doctor
```

全 `[OK]` 再开跑；有 `[FAIL]` 按报告修，禁止跳过体检硬跑。
