# Session Projection 的一致性水位、原子刷新与会话隔离

合并自五篇：投影水位与可丢失客户端状态、revision-bound 刷新、读模型水位与增量折叠、刷新原子提交、会话切换中的运行状态投影。共同主题：**事实在 Journal，UI 读带水位的 projection，live 状态只是可丢失的 overlay**。

## 1. 结构：Journal → Projection → ClientSessionStore

```text
Session Journal
  └─ Projection Registry  -> { sessionId, throughJournalSeq, values }
                                  └─ ClientSessionStore
```

- `throughJournalSeq` 是快照已处理的 Journal 序号。比较它之前先对齐 `sessionId` 和 `historyGeneration`，再用请求发起时的 `requestGeneration` 排除迟到的响应。
- 如果 `sessionRecord`、流式 blocks、最终 messages、Context response、可见 Session 列表各自维护，回复结束或快速切换时输入框、消息、Context 会短暂来自不同事实源：最终回复出现后 Composer 被卸载、旧 Session 的流事件污染当前页、旧 Context describe 覆盖新请求。
- Journal 里的事件一经接受即可参与投影，落盘进度要另查。临时的流式显示由 overlay 承担。
- Projection registry 是纯 fold，不依赖 Electron、React、Provider class、credential。cache 只存 checkpoint 与可重放的派生 state；删 cache 后从 Journal 恢复出相同 state 是正确性要求，命中只影响速度。Trajectory 是同一 Journal 的只读诊断投影，不是第二份日志（否则会出现两套排序与恢复语义）。

## 2. Store 该拒绝什么

[ClientSessionStore](../../../packages/client/client/src/sessions/session.ts) 按会话保存数据，切到 B 后仍能更新 A 的缓存。选中哪一行只决定界面读哪份数据。

```ts
store.applySnapshot(snapshot, { requestGeneration, runtimeInstanceId })
store.applyProjectionValue({ sessionId, throughJournalSeq, key: "composer", value })
```

- 快照拒绝过期请求、较旧的历史代和同代内回退的水位。编辑重发后，历史换代可从更小的序号开始。`reset` 使旧读取失效，下一份 envelope 整体替换旧窗口和投影。
- 单项投影更新单独校验水位，重置中不接收。需要一起展示的快照、窗口和多项值交给 `applyEnvelope`，它会先核对会话和快照水位。
- `liveSeq` 是进程共用的序号，跳号可能来自其他会话。实例切换会清掉 overlay 并标为过期。同一实例内忽略重复或倒退的序号，已有窗口收到 `journal-update` 时才用 Journal 序号检查缺口。缺口或 `resync-required` 需要重读。

Before（反例）：`const session = sessionRecord ?? visibleSessions[0]; const messages = persistedMessages.length ? persistedMessages : streamingBlocks;` ——把列表顺序和临时渲染状态当事实源，无法判断结果属于哪个 Session。

## 3. 水位语义要细分

- 区分已接受、已持久化、已投影、窗口和索引进度。旧页可以扩展历史窗口，但不能让全会话事实倒退。各接口单独决定是否接受同水位更新。
- `plugin/actspace.todo/todo-write` 一批可更新多条任务。按 `todoId` 比较每项的 `revision`，忽略同版和旧版，保留本批没提到的条目。规则见[合并函数](../../../packages/util/shared/src/runtime-v2/todo.ts)。
- 完整事实 projection、跨实体 summary index、有限展示 window 都可删除重建，但不能反过来成为恢复事实源。
- Provider usage、request context estimate、composer phase、Trajectory 用不同 projection key 与明确版本；不要用 token usage 数字代替 request context estimate。

## 4. 实时增量和 Journal 更新

已收到的连续 Journal 更新可以直接推进窗口。只有实时增量时，可按会话合并刷新请求，等投影追上显示中的内容。断序、切换实例或需要重新同步时，按第 2 节处理。

- 只写 overlay 不刷新 snapshot，状态机会按旧 projection 判断 Composer 仍是 `blank`，把 follow-up 输入框挪到 initial 分支，或在 Session 尚未 ready 的窗口完全不渲染。这类 bug 是时序性的：快时正常，IPC/React 批处理稍有延迟就暴露。
- 快照接管 overlay 的条件是水位追平或超前。高频通知应合并处理，检查最后一次同步有没有被漏掉。
- projection 落后期间 UI 用安全降级状态，别把用户输入入口藏掉。
- 陷阱：只比较 `liveSeq` 忽略 `throughJournalSeq`；刷新时重新 `select(sessionId)` 把正在显示的 Session 置 loading（闪烁/输入框卸载）；snapshot 更新后忘清 overlay（完成后仍显示运行中）；只测理想顺序，没覆盖 live event 在首次 open 完成前到达的竞态；发现 gap 仍继续追加 overlay。

## 5. 原子提交：batch()

- 一个回合中，实时增量和投影读取可能先后到达。若每个字段分别通知，React 会在同一水位看到多组中间状态。
- 对外暴露小型 `batch()` 事务边界：snapshot、composer、usage、trajectory 先写入 store，最后只通知一次。UI 一次渲染对应一个一致性水位。
- `batch()` 只合并通知，不改变 revision 检查与过期拒绝；事务内可多次写同一 Session，结束时用最新 cell 通知。
- 后台刷新区分“首次加载”与“已有内容的增量同步”：已有 ready snapshot 时刷新期间保持 ready，只替换最终 revision；初次打开仍可 loading，不能把 `preserveReady` 当错误隐藏机制。

## 6. 会话切换不是运行切换

- 执行循环属于 Runtime 的会话 ID，renderer 的选中会话只是视口。把流式状态、工具 Map、停止按钮绑在全局 `active` 引用上，切换时清空会让后台任务继续跑但 UI 丢事件；晚返回的历史快照还会覆盖新会话。
- 三层键：`sessionId` 隔离会话，`agentRunId` 隔离回合，`toolCallId` 隔离工具。事件先写入所属会话的内存投影，只有当前选中会话触发 React 消息渲染。
- 历史读取要有 per-session version，完成回调先让旧读取失效，再合并稳定 ID，避免重复、倒退、串线。审批查询返回时比较版本；Bash 任务更新按 `sessionId + taskId` 保存，不用全局 task ID。
- 泛化：多标签编辑器、下载管理器、后台任务面板——“正在运行什么”与“用户正在看什么”建成不同状态，切换只改观察者，不改生产者。

## 自检

1. B 已选中时，A 的晚到响应应该更新哪个缓存？什么情况下连 A 的缓存也不能更新？
2. 删除 Projection Cache 后系统从哪里恢复事实，为什么结果相同？
3. 最终 assistant message commit 后，Composer 为什么不能由 `messages.length` 决定是否卸载？
4. live event 的 `throughJournalSeq` 小于当前 snapshot 怎么办？projection 暂不可用时 Composer 的安全默认是什么？

来源：`docs/histories/2026-08/20260830-2311-session-projection-runtime.md` 及 2026-09 Session 统一改造。
