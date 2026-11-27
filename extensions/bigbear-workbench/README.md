# dsh-bigbear-workbench

Bigbear 自动化工作台：把 `extensions/bigbear-toolkit` 的自动化能力聚合成 dsh web 客户端里的一个面板（会话内「自动化工作台」标签页 + 首页侧栏入口）。

## 面板分区

| 分区 | 数据面 | 操作 |
|---|---|---|
| 链路流水线 | `/bigbear-workbench` → `AI-项目状态.<chain>.json` + `pipelines/*.json` | 跑门禁 / 标记完成 / 标记失败（spawn `ledger.py`） |
| 测试执行与报告 | `/bigbear-workbench` → `AI-自动化测试报告/` | 后台提交（spawn `bigbear-test-runner --submit`）、报告 HTML 打开 |
| 定时调度任务 | `/dsh-automation` 通道（客户端直连，复用 dsh-automation 插件） | 暂停 / 恢复 / 立即运行 |
| 后台任务 | `ctx.jobs` 浏览器服务（job-controller） | 终止 |

工作区选择器列出宿主 `workspaceRegistry` 的全部工作区；环境徽标显示 `.venv-bigbear` 与 provision 清单状态，可一键后台自举（spawn `provision.py`）。

## 环境要求

- `extensions/bigbear-toolkit` 存在（相对本包定位，可用行配置 `toolkitDir` 或环境变量 `BIGBEAR_TOOLKIT_DIR` 覆盖）
- 目标工作区已跑过 `bigbear-env-bootstrap`（`.venv-bigbear`），缺失时环境区给出一键自举

## 构建

```sh
cd extensions/bigbear-workbench
pnpm run bundle        # tsdown 双面构建 → lib/
node --import tsx --test tests/*.test.ts
```

接入运行中的 profile：`node extensions/install-to-profile.mjs web`，重启 dsh web 生效。

## 边界

- `/bigbear-workbench` 通道 loopback-only；非本机来源（如手机经 LAN 访问）时触发类操作会被宿主 fence 拒绝
- ledger 推进只允许「当前步骤」，与回合合同同语义，不做任意跳步
- workflow 无 list 服务，后台任务区展示本会话 jobs（含 kind=workflow）
