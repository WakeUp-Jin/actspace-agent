## [2026-12-18 21:20] | Task: 恢复桌面端模型目录自动同步

### 🤖 Execution Context

- Codex，GPT-6，本地命令行。桌面交互由 GPT-6.1 Sol 验收。

### 📥 User Query

> 修复公开目录已收录的新模型在设置中仍提示「不在模型目录中」的问题。今后上游新增模型应自动同步，保留既有价格和手动配置。

### 🛠 Changes Overview

- 桌面本机 Host 启动恢复增量缓存，后台分别检查 models.dev 与 OpenRouter。每个来源成功后 24 小时再检查，失败 15 分钟后重试，关闭时取消任务。
- 复用随包目录的合并规则，按来源、提供商和模型 ID 只追加新条目。目录与设置写入串行发布，通知已打开的设置页并更新后续请求。保持设置版本和已准备的请求不变。
- 补充定时、离线、缓存、重试、关闭、路由、手动配置和页面刷新测试，同步设计、安全、用户文档和更新日志。

### 🧠 Design Intent (Why)

2026-11-08 为保护锁定价格移除了运行时刷新。连接探测只获取接口可用的模型 ID，无法补齐本机目录。将增量缓存与随包目录分开可以同时保留锁价和新模型识别。

### Unverified & Leftovers（未验证与遗留）

- 真实 Electron 使用隔离目录，将缓存检查时间设在接近到期的位置。停留在连接详情页，两个真实公共来源共补充 118 条记录。截图及辅助功能树确认 Astra 从未收录自动变为显示名称、上下文与能力，未收录的 codex-auto-review 保留提示。
- 24 小时周期和故障重试用模拟时钟验证，未连续实跑一天，未调用付费模型。未覆盖其他操作系统的实机交互。

### 📁 Files Modified

- `packages/host/agent-host/src/catalog-sync.ts`、`bootstrap.ts`、`node-ports/` 与对应测试
- `packages/settings/settings/src/store.ts`、`packages/llm/llm-service/src/model-settings.ts`、`packages/util/shared/src/`
- `apps/desktop/src/renderer/components/settings/models/use-model-connections.ts` 与 `apps/desktop/src/renderer/test/model-settings.test.tsx`
- `docs/design-docs/model-context/agent-model-catalog-and-usage-cost.md` 等相关文档
