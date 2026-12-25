## [2026-12-25 13:00] | Task: 协调 Agent 运行中可以继续追问

### Execution Context

- Agent ID：Claude Code 主会话
- Base Model：claude-opus-5-6
- Runtime：Claude Code

### User Query

> 协调 Agent 刚启动或正在工作时仍能追问，消息依次排队，需要时用回车引导。关掉 PR #266，拉新分支重写。

### Changes Overview

- 主会话的队列操作从 `App.tsx` 抽成按会话 id 执行的 `use-message-queue.ts`，Space 协调 Agent 直接复用。原来 `SpaceDock` 没给输入框传队列，运行中就被锁住，这是问题的根因。
- 协调 Agent 的托盘去掉成员来信。输入框没有任何内容时单按 Enter 引导第一条，输入法组字、长按、带修饰键都不算。
- 同一会话的发送串行提交（`serial-by-key.ts`）。原来连着发两条会同时提交，每会话只有一格的未确认记录会被后一条盖掉。
- 消息放回输入框统一走 `return-to-input.ts`，和已有内容合并，并写进草稿。用户改动后旧草稿作废，发送成功不再清除草稿：原来前一条被拒、后一条马上成功时，会把刚放回的内容清掉。
- Space 里本机会话的输入框用本机的运行目标，不再受主栏选中的服务器限制。

### Design Intent

PR #266 另做了一套「待提交消息」列表来保存没提交完的消息，每次发送都会闪一下，协调 Agent 的特例也进了通用的提交代码。这次不新增界面和持久化：Host 的队列已经是事实源，提交前那一小段只要保证顺序和不丢字。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只跑了 renderer 自动化测试（mock Host），没有在 Electron 里连真实模型看过。建议验：协调 Agent 工作时连发两条、引导一条、停止后继续发送。
- **遗留**：两条连着发、都被拒时，放回输入框的顺序是后一条在前。提交结果未知、且放回时和新打的字合并过，再次发送会当成新消息，Host 其实已收到的话会重复一条。

### Files Modified

- `apps/desktop/src/renderer/App.tsx`、`components/Composer.tsx`、`components/composer/`、`components/space/session/SpaceDock.tsx`、`components/right-panel/side-chat/side-chat-runtime.ts`
- `apps/desktop/src/renderer/session/message-queue.ts`、`return-to-input.ts`、`serial-by-key.ts`
- `apps/desktop/src/renderer/test/space-coordinator-followup.test.tsx`、`returned-draft.test.tsx`
