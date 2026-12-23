# Inbox Claim 也是 Durable Surface：不要只按事件类型投影消息

## 是什么

普通排队输入由 Task 认领并写 `user/message`。Inbox 通知可以通过 `agent/inbox/spliced` 的 `claim` 进入对话。二者的正文都在 `data.content`，由 `surfaceNode(event)` 派生用户节点。后台唤醒本身没有额外的用户消息，见[内容派生](../../design-docs/agent-plugin-runtime/agent-spec-surface-derived.md)和[队列认领](client-queue-server-inbox-handoff.md)。

## 为什么需要

流式期间，前端可以暂时从 live overlay 显示用户输入；模型完成后 overlay 会被清理，UI 重新读取 durable Session projection。如果 projection 漏掉 Inbox claim 的 user node，就会出现“发送时看得到，回复完成后消失”的时序性问题。

## 怎么用

[聊天投影](../../../packages/client/client/src/sessions/chat.ts)先处理通知，再判断节点是否在当前对话中可见。

1. 通常入队只表示待处理。插件修改的结果通知需要立即反映审批状态，入队时就展示并记下消息 ID。
2. 同一窗口里，已经显示的结果通知在 claim 时跳过。只拿到 claim 的窗口仍可以从该事件独立恢复正文。
3. 其余 claim 和普通 `user/message` 都通过 `appendNode` 和 `activeSurface.showsMessage` 判断是否展示。模型读取与用户看到通知的时间可以不同。

## 核心要点

1. 事件类型不是唯一语义来源；同一个事件可能同时描述队列状态和 Surface 物化。
2. UI 的 durable 消息列表必须从 Journal projection 重建，不能依赖 streaming overlay 续存。
3. 投影前用 `messageId` 对照 active Surface，避免把非当前 Surface 或系统 Inbox 事件渲染成用户消息。

## 常见陷阱

- 只为 `user/message` 写 projection 分支，忽略 Inbox claim 的用户 Surface。
- 忽略插件修改通知的提前展示，或在同一窗口把它的 enqueue 和 claim 各显示一次。
- 只测流式状态，不测 overlay 清理后的 durable snapshot。

## 自检问题

1. 为什么 `AgentLoop` 已经 claim 了 Inbox 后，不一定还会产生 `user/message`？
2. 为什么同时拿到入队与认领的窗口，和只有认领的窗口，都应显示一次插件修改通知？
3. 为什么单独加载 claim 可以推出用户节点？
