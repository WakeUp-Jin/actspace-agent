## [2026-12-13 17:30] | Task: 修命令块复制按钮悬停与 Space 工具行

### 🤖 Execution Context

- **Agent ID**: `sonnet-worker`
- **Base Model**: `Claude Sonnet 5.5`
- **Runtime**: `Claude Agent SDK`

### 📥 User Query

> 1. 设置 › Agent 服务器 › 添加服务器的深色命令块里，「复制」按钮悬停时深字压在深底上看不清。
> 2. Space 协调 Agent 的 `assign_task` 工具行显示原始 JSON，悬停时弹出占半屏的黑色浮层。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（renderer）、`packages/client/client`、`packages/space/tool-space`

**Key Actions:**

- **命令块**：`CommandBlock` 在块上除了 `text-muted` / `hover-overlay` 也局部改写 `text`，ghost 按钮悬停用的 `text-main` 随之变成终端浅色。
- **Space 工具行**：新增 `space-tool-title.ts`，给 `message_agents`、`assign_task`、`add_member`、`suggest_keep`、`board_read`、`board_update`、`reply_external`、`propose_subscription`、`session_history` 写一行摘要；这些工具（含 `send_file`）的行内容不再拼上 summary 和模型读的 JSON，失败时才带原因。
- **assign_task 结果详情**：`present` 把任务编号和负责人名字放进 `result` 详情，一行读它写「派活 T1 给 Codex：标题」。
- **悬停浮层**：`OverflowToolLine` 的浮层最多 6 行、400 字，aria-label 同样截断。

### 🧠 Design Intent (Why)

这些工具原来落到通用兜底，行内容是「工具名: summary + 结果 JSON」。别的工具（Read、send_file 标题）都有一行摘要，Space 工具补齐同一风格；浮层限长是为了任何工具（含老会话里已存的原始行）都不会铺开几千字。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只在浏览器里用样例页看了静态截图（悬停态用固定类名模拟），没在 Electron 里真实悬停和跑 Space 会话。
- **遗留**：无。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/settings/hosts/CommandBlock.tsx`
- `apps/desktop/src/renderer/components/messages/ToolLogLine.tsx`
- `packages/client/client/src/sessions/space-tool-title.ts`
- `packages/client/client/src/sessions/tool-card.ts`
- `packages/space/tool-space/src/tools.ts`
- `docs/design-docs/frontend/front-中间消息区规范.md`
