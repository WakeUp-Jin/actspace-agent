## [2026-12-04 15:00] | Task: Space V1 批 2 —— Host 单例按 harness 拆开

### 🤖 Execution Context

- **Agent ID**: `executor B（批 2，由主会话分派）`
- **Base Model**: `Claude Opus 级 worker`
- **Runtime**: `Claude Agent SDK，worktree multe-agent-v1`

### 📥 User Query

> 执行 Space V1 后端计划 b-host-decouple：文本登记表按 harness 分开；会话投影和 agent.registry 加 harness 维度；五个行为类 Host 行搬进 harness；审批请求带 ownerAgentId；收窄 hostPatch；更新 V1-02 设计文档。

### 🛠 Changes Overview

**Scope:** `context-texts`、`session-projection`、`tool-todo`、`session-checkpoint-policy`、`side-chat`、`harness-engineer`、`agent`、`tool-runtime`、`agent-host`、`runtime`、`apps/desktop/src/main`、V1-02 设计文档

**Key Actions:**

- **文本登记表**: 新增表中心 `ContextTextHub`，每套 harness 一张表，默认文本全局登记一次，Host 代码读 `main` 的；`context-texts` 插件经 Host 端口 `actspace.host.context-texts` 取各自的表，配置带 `harnessId`。
- **行为类搬进 harness**: `session-checkpoint-policy`、`todo-projection`、`side-chat`、`harness-engineer-prompt` 的目录行改为 harness 行，`context-texts` 两边都装（目录字段 `instances: "per-harness"`）；默认 harness 给这几行的配置带 `harnessId`。
- **共享注册表加 harness 维度**: `session.projection` 的贡献者按 harness 引用计数；`agent.registry` 的 `publish` 可带 `harnessId`，另有 `harnessOf`。
- **审批**: 审批请求带 `ownerAgentId`（底座会话没有），`approval-broker`、待处理列表、Host 审批列表都认这个字段。
- **主 Agent 形态**: 每套 harness 登记自己的形态；没装的工具对应的必选成员改成可选（`agentFormForRegisteredTools`）。
- **`hostPatch` 收窄**: 碰「在 harness 里也装一份」的行时报错，写明「改成在 harness 里装副本」；插件页按目录字段显示范围。
- **设计文档**: V1-02 加 5.1（三类拆法和引擎类不复制的理由）、补 8.2、补第 9 节的改动清单。

### 🧠 Design Intent (Why)

每个 Agent 一套 harness 之后，凡是「这套 harness 怎么做事」的东西都不能再是整个应用里的一份：文本、检查点策略、待办投影、侧边对话提示词、工程师提示词。共用的资源（审批、投影、登记表）只加归属维度，不复制；日志编码、持久化、会话运行时、统计读模型是引擎，只能有一份。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：整套 Host 启动的测试（`launch`、`hand-seed`、`evolution`、`browser-capability` 等）因为生成的 `cordis.yml` 还是旧的无法跑通，需要先重新生成再跑；多个 harness 同时装在真实 Electron 里的行为没验。
- **遗留**：`harness-control` 的 `builtin()` 和 `agent-runtime-plugin.ts` 还没把 harness id 传给默认 harness（现在默认 `main`）；共享类型 `ApprovalRequest`、`ContextTextsService` 没声明新字段；`hostPatch` 的完整限制还要在 `launch.ts`、`plugin-manager` 一侧补。

### 📁 Files Modified

- `packages/context/context-texts/src/**`
- `packages/session/session-projection/src/plugin.ts`
- `packages/todo/tool-todo/src/projection-plugin.ts`
- `packages/side-chat/side-chat/src/plugin.ts`
- `packages/harness-evolution/harness-engineer/src/prompt-plugin.ts`
- `packages/core/agent/src/registry.ts`、`agent-form.ts`
- `packages/core/runtime/src/harness/default-harness.ts`、`agent-factory-plugin.ts`、`plugin-catalog.ts`、`manifests.ts`、`startup/boot.ts`、`profiles/composition.ts`
- `packages/core/tool-runtime/src/prepared-execution.ts`
- `packages/host/agent-host/src/approval.ts`
- `apps/desktop/src/main/approval-registry.ts`、`runtime-v2/approval-broker.ts`、`plugins/plugins-ipc.ts`
- `docs/design-docs/多智能体协作/agent-space-V1-02-Agent与名册.md`
