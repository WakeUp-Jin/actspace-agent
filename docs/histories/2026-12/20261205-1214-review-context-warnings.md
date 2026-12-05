## [2026-12-05 12:14] | Task: 限定自进化审阅摘要的上下文提醒

### 🤖 Execution Context

- **Agent ID**: `d8-1`
- **Base Model**: `GPT-6`（Codex，具体型号未暴露）
- **Runtime**: `Codex CLI`

### 📥 User Query

> D8 第一项：自进化审阅摘要仅保留本次修改实际碰到的上下文提醒；保留 warnings 数据和运行卡、inspect、工程师快照的使用。先红测试再修复，不提交、不构建、不操作开发版 Electron。

### 🛠 Changes Overview

**Scope:** `@actspace/plugin-manager` 和上下文自进化设计文档。

- 在生成摘要处按本次改动路径匹配同包完整路径；无路径时用登记确认同包条目。
- Agent 私有路径复用 `changedPathsBetween` 的 `agent-context` 视图；配置修改仅匹配实际切换或重排的贡献。
- 增加底座、Agent 私有文本贯穿测试，以及跨包同条目、可选标识、全局提醒和启用/顺序边界测试；同步摘要规则。

### 🧠 Design Intent (Why)

全局快照的提醒在运行卡和查询中有用途，但反复混进无关修改的审阅摘要会掩盖真正改动。过滤仅发生在摘要生成处，保持提醒数据来源和其他消费端不变。

### Unverified & Leftovers（未验证与遗留）

- **验证**：红测试确认底座和私有文本均泄漏无关提醒；修复后定向测试 14 项通过，4 个相关包 typecheck 与全仓 lint 通过。包级完整 Vitest 为 17 个文件、129 项全部通过。
- **未验证**：真实 Electron 审阅卡和自进化页交互；交由并行验收执行者按报告复验。未构建或重启开发版。
- **遗留**：无。

### 📁 Files Modified

- `packages/harness-evolution/plugin-manager/src/edits.ts`
- `packages/harness-evolution/plugin-manager/src/context-warnings.ts`
- `packages/harness-evolution/plugin-manager/src/test/review-context.test.ts`
- `packages/harness-evolution/plugin-manager/src/test/context-warnings.test.ts`
- `docs/design-docs/自进化的方案设计/V3-03-上下文自进化-修改流程-评估与页面.md`
