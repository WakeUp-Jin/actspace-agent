# 对话内容只存一份：surface 只做标记，节点从 data 推出

> 管日志里进入模型对话的那几种事件（用户消息、回复、工具结果、Inbox 插入、恢复结果、压缩替换）把内容存在哪里，以及所有读取方怎样拿到对话节点。事件词汇见[事件模型](agent-spec-dsh-event-model.md) §7，请求记录见[请求记录](agent-spec-request-record.md)，投影架构见[Runtime Projection](agent-spec-runtime-projection.md)。

## 1. 内容归属

每条事件只在 `data` 存储一次模型可见的内容。外层 `surface` 只说明怎样把事件作用到对话。读取一段事件就能推导出这一段的节点。

## 2. 为什么只存一份

工具结果常占据整条记录的大部分。在 `surface` 再写一份正文会挤占单条记录的大小预算，也会让读取、解析、校验和跨进程传输重复处理同一份内容。

## 3. 推导边界

内容和节点类型的对应关系只在 [`surfaceNode`](../../../packages/util/shared/src/runtime-v2/session-events.ts) 维护。所有读取方使用同一映射，新增可进入对话的事件时同步更新 codec、关系校验和读写测试。

## 4. 事件格式

### 4.1 envelope 的 `surface` 只做标记

```ts
type SessionSurfaceOperationV1 =
  | { readonly kind: "append" }
  | { readonly kind: "replace"; readonly start: number; readonly end: number; readonly sourceEventSeqs: readonly number[] };
```

- `null` 表示不进入对话，`append` 表示追加，`replace` 表示替换一段。标记上不能再放 `node`。
- 「这条事件有没有 surface」的现有规则不变。例如：失败且没有内容的 assistant 不追加；Inbox 的 discard 不进入；辅助请求不能改 surface。

### 4.2 节点由一个函数从 `data` 推出

`@actspace/shared/runtime-v2` 导出 `surfaceNode(event): SessionSurfaceNodeV1 | null`。`surface` 为 `null` 时返回 `null`，否则按事件类型推出：

| 事件 | `kind` | `messageId` | `content` | 其他 |
|---|---|---|---|---|
| `user/message` | `user` | `data.messageId` | `data.content` | |
| `assistant/message` | `assistant` | `data.messageId` | `data.content` | |
| `tool/result` | `tool-result` | `` `tool-${data.callId}` `` | `data.modelOutput` | `callId`；`isError = data.status !== "completed"` |
| `tool/recovery-outcome` | `tool-result` | `` `recovery-${data.repairId}-${data.callId}` `` | `data.content` | `callId`；`isError: true` |
| `agent/inbox/spliced`（claim） | `user` | `data.messageId` | `data.content`（见 §8 第 2 条） | |
| `surface/replaced` | `data.node.kind` | `data.node.messageId` | `data.node.content` | `data.node` 是压缩摘要节点 |

- 推出的节点直接引用 `data` 里的对象，不复制。内存里只有一份内容。

### 4.3 校验

- **envelope**（`event-envelope.ts`）：`surface` 只允许 §4.1 的两种形状；出现 `node` 字段直接拒绝。
- [核心 codec](../../../packages/session/session-journal/src/core-codecs.ts)校验各类事件的字段，例如 `tool/recovery-outcome` 的 `content` 和 `surface/replaced` 的 `data.node`。
- [关系校验](../../../packages/session/session-journal/src/invariant-validator.ts)确认进入 Surface 的事件能从 data 推出节点。Inbox claim 必须按顺序追加用户节点，在来源中引用对应的入队事件。`SessionSurface.apply()` 使用 `surfaceNode(event)` 读取这些节点。

## 5. 写入方

消息、工具结果和恢复事件把正文写入上表对应的字段。压缩替换把摘要写到 `data.node`，在 `surface` 记录范围和来源序号。测试和 mock 构造的事件也遵守同一格式。

## 6. 读取方

读取单条事件时调用 `surfaceNode(event)`。读取折叠后的会话时使用 `SessionSurface` 的 `entries[].node`。上下文组装、估算、转写、审批、聊天和轨迹共用推导结果。只需定位窗口的代码读范围和来源序号。

## 7. 容量与测量

单条记录上限还要容纳元数据和编码开销，不能把上限当作可写入的正文长度。实机分配量需要在同一输入、相同采样条件下比较，见[性能待办](../../exec-plans/perf-backlog.md)。

## 8. 格式约束与理由

1. 校验器拒绝带 `surface.node` 的旧记录。格式不兼容时保留原始数据，按[会话格式规范](agent-spec-session-format-v1.md)处理。
2. Inbox 的 enqueue 用 `content` 显示待处理队列。claim 也带 `content`，使只加载后半段日志的读取方能独立推出节点，不需要回查 enqueue。
3. `tool-result` 的 `messageId` 和 `isError` 由 `surfaceNode` 按表中规则计算。

## 9. 验收

- 用[等价性测试](../../../apps/desktop/src/main/test/surface-derived-equivalence.test.ts)核对会话折叠、上下文、转写、估算和客户端投影结果。
- envelope 拒绝在 surface 中另存 node。分别验证 codec 对恢复内容与替换节点的检查，以及关系校验对缺少正文的用户消息和 Inbox claim 的拒绝。
- 覆盖压缩、崩溃恢复、[队列认领](../../../packages/core/agent-service/src/task-ledger.ts)写入的 `user/message`、子 Agent 的 Inbox 通知，以及子会话回放。
- `pnpm typecheck`、各包测试、`test:contract-matrix`、`check:harness-events`、`check:docs` 通过。
- 需要核实实际内存收益时，按[内存采样方法](../../tools/heap-monitor/README.md)记录相同场景和操作区间。

## 10. 排除的方案

- **只删 `tool/result` 的重复，其他事件不动：** 写入方和读取方就要同时支持「节点在 surface 里」和「节点从 data 推出」两种来源，两套规则长期并存。
- **反过来只在 surface 存、删掉 data 里的内容：** `data.modelOutput` 和 `data.content` 还被工具卡片、轨迹、用量统计、子 Agent 结果等按事件类型直接读。改它们比改 surface 读取方多，而且和 DSH 的方向相反。
- **把 `data.modelOutput` 改名成 DSH 的 `data.message`：** 只是改名，体积没有变化，还会多碰工具卡片和轨迹。不做。
