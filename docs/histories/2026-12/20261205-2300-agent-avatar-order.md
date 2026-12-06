## [2026-12-05 23:00] | Task: Agent 头像扩到 21 张，按顺序取号

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话`（实现：Sonnet 子智能体）
- **Base Model**: `claude-opus-5-5`
- **Runtime**: `Claude Code CLI`

### 📥 User Query

> 子智能体的头像数量不够用，按现有风格再来一批。取头像要按顺序取、尽量不重复，现在有 20 多张，创建到 40 个智能体才需要重复。取的逻辑和算法要看一下。这次算 bug 修复，设计规范和计划写轻一点。

### 🛠 Changes Overview

**Scope:** `packages/util/shared`、`packages/client/client`、`packages/subagent/subagent`、`packages/core/agent`、`packages/space/roster`、`apps/desktop`（renderer）、设计文档

**Key Actions:**

- **新头像**：用新的 image-gen skill（AIAPI `gpt-image-2.6`，参考现有 2、5、9 号和选中的候选）生成两轮共 40 张候选，用户挑 12 张，按挑选顺序存成 `companion-10..21.webp`（128 无损 WebP），来源写进素材 README。
- **子智能体按派出顺序取号**：`SubagentView.ordinal` 是主会话 journal 里 `subagent/spawned` 的先后（从 1 数），不另存，老会话也能算。派发卡片、来信卡片、右侧子 Agent 面板都读它（`subagentAvatarNumber`：第 22 个回到 1 号）。来信通知在发出时带上发信人的序号；`inbox.ts` 的通知解析、两处客户端解析放行这个字段。老来信没带的，用同一消息列表里它的派发卡片的序号（`SubagentOrdinalContext`）；都没有才按 id 哈希。
- **名册 Agent 取用得最少的号**：`nextAgentAvatar`（1..21 里已用次数最少的，一样少取小号）。名册服务新建时没给头像就用它；启动时把 `avatar` 为 0 的老记录按创建时间补号写回。修掉了协调 Agent 建的局部 Agent、迁移出来的「我的 Agent」全显示 1 号的问题。
- **名册表单**：头像从 5 选 1 改成 21 选 1（7 列网格），默认选中名册里用得最少的号。
- **一份图表**：`AgentIdentity.tsx` 不再自己导入 9 张图，和 Space 共用 `avatar-assets.ts`；`COMPANION_COUNT === AGENT_AVATAR_COUNT` 有测试守着。

### 🧠 Design Intent (Why)

哈希取余在 9 张图上派两三个就会撞，换成 21 张也一样会提前撞；按顺序取才能保证 21 个以内不重复。子智能体的序号直接从 journal 顺序折叠，不用改存储格式，老会话也一并变成按顺序。名册 Agent 用「用得最少」而不是「按数量轮转」，删掉 Agent 后空出的号会先被补上。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：没在 Electron 里看名册表单 7×3 网格的样子；没实机派 3 个子智能体看卡片、来信、右侧面板三处是否同图且互不相同（单测覆盖了数据链路）。
- **会变的**：老会话的子智能体头像会变成按派出顺序（用户已接受）；极老的、没有派发卡片可对照的来信退回哈希，取余从 9 变 21。
- **素材候选**：`/tmp/avatar-gen/` 里的候选图和提示词是临时文件，重启会清掉。

### 📁 Files Modified

- `packages/util/shared/src/space/agent.ts`、`runtime-v2/subagent-projection.ts`、`runtime-v2/core-events.ts`、`runtime-v2/live-event.ts`、`session/tool-preview.ts`、`session/events.ts`、`session-selectors.ts`
- `packages/client/client/src/sessions/{tool-card,subagent-list,chat}.ts`、`live/{stream-blocks,stream-adapter}.ts`
- `packages/subagent/subagent/src/manager.ts`、`packages/core/agent/src/inbox.ts`
- `packages/space/roster/src/service.ts`、`record-file.ts`
- `apps/desktop/src/renderer/assets/subagents/`（companion-10..21、README）
- `apps/desktop/src/renderer/components/messages/{AgentIdentity,AgentRunBlock,SubagentMessageCard}.tsx`、`subagent-status-context.ts`、`ConversationView.tsx`、`right-panel/SubagentsPanel.tsx`、`space/avatar/avatar-assets.ts`、`space/roster/{AgentFormDialog,RosterPage}.tsx`
- `docs/design-docs/frontend/front-子Agent与后台任务规范.md`、`docs/design-docs/多智能体协作/{agent-space-V1-02-Agent与名册,front-space-V1-界面规范,front-space-工作台设计}.md`
