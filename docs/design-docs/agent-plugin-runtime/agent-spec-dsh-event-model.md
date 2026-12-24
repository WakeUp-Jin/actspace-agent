# DSH 风格 Session 事件模型

本文说明 Session 的持久事实、运行时干预和通知。CLI 的单次 `run` 和常驻 Host 共用会话契约。写入与落盘时机见[持久化规范](agent-spec-session-core-persistence-separation.md)，Host 生命周期见[Host 指南](agent-host-guide.md)。

## 1. 依据与边界

[核心 codec](../../../packages/session/session-journal/src/core-codecs.ts)决定可识别的记录，[CoreEventDataMap](../../../packages/util/shared/src/runtime-v2/core-events.ts)约束当前写入字段，[默认 Loop](../../../packages/core/agent-loop/src/loop.ts)决定主请求的写入时序。完整信封见[Session Format v1](agent-spec-session-format-v1.md)。

本文只规定 Session 事件、重放和事件到 UI/通知的投影。Cordis 插入点见 [Agent Loop 插入面](./agent-spec-cordis-event-abi-and-eventhub-retirement.md)，工具的执行顺序和终态见 [Tool Runtime ABI](./agent-spec-tool-runtime-abi.md)。

## 2. 三个事件平面

| 平面 | 标记 | 目的 | 是否进入 Session JSONL |
|---|---|---|---|
| 持久化事实 | `[S]` | 可重放、可恢复、可审计的唯一事实源 | 是，按 `seq` 追加 |
| Agent Loop 干预 | `[I]` | Cordis waterfall/serial 的运行时插入点 | 否；干预结果通过 `[S]` 事实体现 |
| 通知 | `[N]` | 低延迟 UI、宿主和观测订阅 | 通常否；`session/event` 在内存接纳并进入持久化队列后广播 `[S]` |

`[I]` 事件不能悄悄改变已提交事实；任何改变都必须在后续持久化事件中可见。`[N]` 事件丢失不影响 Session 恢复，通知消费者必须能从 `[S]` 重建状态。

## 3. 14 种核心事件及写入范围

Todo 新事件为 `plugin/actspace.todo/todo-write`，owner 为 `actspace.todo`，required / version 1。旧 required `todo/write` 没有兼容 Codec，会产生 `UNKNOWN_REQUIRED_CODEC` 并进入 browse-only；详见 [工具边界](agent-tool-plugin-boundaries.md)。

`CORE_EVENT_TYPES` 注册 14 种核心类型，字段以 [CoreEventDataMap](../../../packages/util/shared/src/runtime-v2/core-events.ts) 为准。请求相关事件共用 `requestId`、`turnId`、`stepId`，恢复补记可有精简形状。

| 事件 | 写入时机 | Surface |
|---|---|---|
| `turn/start`、`turn/end` | 回合开始、收束 | internal |
| `step/start`、`step/end` | 步骤启动、收束 | internal |
| `user/message` | 领取用户任务或补记直接输入 | user |
| `assistant/chunk` | 只读兼容旧日志。新流式片段走[实时通道](agent-spec-live-assistant-stream.md) | 不独立成节点 |
| `assistant/message` | 模型回答收束 | assistant，失败时根据是否有部分内容决定 |
| `tool/call` | 模型请求工具 | internal |
| `tool/result` | 工具调用收束 | tool-result |
| `request/header` | 每次请求尝试 | internal |
| `request/system-prompt` | 系统提示词改变 | internal |
| `request/tools` | 工具定义改变 | internal |
| `request/context` | 请求上下文快照，见[请求记录](agent-spec-request-record.md) | internal |
| `session/end-seed` | 正常关闭时的收尾记录 | internal |

正常响应即使没有正文，也要在 `step/end` 前写入唯一的 `assistant/message`，保留请求标识、空内容、结束原因和真实用量，以关闭请求。

### 3.1 写入顺序

一个无工具回合的顺序是：`turn/start` → `user/message`（直接输入且尚未写入时）→ `step/start` → `request/header` → `request/system-prompt`（变化才写）→ `request/tools`（变化才写）→ `request/context` → `assistant/message` → `step/end` → `turn/end`。流式片段走实时通道，不进 Journal。正常关闭时另写 `session/end-seed`。

- 含工具时，`assistant/message` 之后依次写 `tool/call`、`tool/result`，再写 `step/end`。主模型需要继续生成就开启新的 `step`。本轮结束前经过 `agent/turn-stopping` 干预，再写 `turn/end`。
- 一个 `step` 可包含多次请求尝试。重试仍属于同一 `step`，通过扩展事件记录，不伪造新的 `turn`。
- 工具内部的辅助模型请求归属既有父工具与 Step，使用独立辅助生命周期，不新建主循环 Step。
- TaskLedger 领取用户任务时可在 `turn/start` 前写入 `user/message`，不带 `turnId`。Loop 按 `messageId` 去重。
- 每次事件接纳和入队后均可通知观察者，通知不占 Journal 序号。权限等旁路事件穿插其间。

## 4. Event Envelope

所有 `[S]` 记录使用统一 Envelope，JSONL 每行一个完整对象：

```text
recordKind   = "event"
seq          = 从 0 开始严格连续的 session 内序号；Header 不占 seq
type         = 上述事件名
eventVersion = 事件 codec 版本，当前从 1 开始
criticality  = "required" | "ignorable"，由 codec 固定
time         = RFC3339 UTC 时间
source       = { ownerPluginId, agentId?, turnId?, stepId? }
data         = 事件 payload，禁止把 UI 临时字段塞入此处
surface      = null | { kind: "append" } | { kind: "replace", start, end, sourceEventSeqs }   // 只做标记，节点由 surfaceNode(event) 从 data 推出
provenance   = { sourceEventSeqs: number[], contributorIds: string[], runtimeSelectionSeq: number | null }
```

`seq` 从 0 开始，由 Journal 分配。`provenance.sourceEventSeqs` 引用已有持久事实。当前流式片段没有 Journal 序号，投影从收束后的 `assistant/message` 读取正文和用量。

Journal 的 append 是唯一逻辑提交点：先校验 codec 和序号并接纳到内存，再由 coordinator 接收入队，随后发布 `session/event` 通知。`append` 不承诺已经落盘；`flush(throughSeq)` 成功才证明对应连续前缀 durable。通知失败不得回滚事实或阻断 coordinator。

## 5. 扩展事件

核心集合之外的持久事件在 `PERSISTED_EXTENSION_EVENT_TYPES` 或所属插件的 codec 中登记。当前实际写入的事件以 [CoreEventDataMap](../../../packages/util/shared/src/runtime-v2/core-events.ts) 为准。codec 列表里不在这张表中的类型（插件自带事件除外）只用于兼容读取或预留，没有生产者，不要基于它们做投影或订阅。

### 5.1 主请求的终态字段

旧的 `turn/started`、`request/snapshot`、持久化 `llm/usage` 等名称不提供兼容读取。当前同名 `llm/chunk` 只是非持久化增量通知。

主循环请求的 usage、finish、error、abort 都归入 `assistant/message`（含首 token 时间 `firstTokenAt`）、`step/end`/`turn/end` 的结构化字段；重试用 `llm/retry*` 扩展事件表达。辅助请求使用下述独立事实，不污染主请求用量。

失败回合在 `turn/end(reason=failed)` 的可选 `failure` 中保存脱敏、有界原因；live 与恢复后的 UI 使用同一失败信息。旧记录缺少该字段时展示明确的通用失败提示，`agent/error` 仍是通知，不要求成为独立 Journal 事件。

### 5.2 辅助请求生命周期

`llm/auxiliary-start` 和 `llm/auxiliary-end` 是必需的扩展事件，`surface: null`。`logicalRequestId` 标识逻辑请求，`attemptId` 标识一次尝试。启动记录先于分发，不能据此证明服务商已收到请求。按 [purpose 定义](../../../packages/util/shared/src/runtime-v2/core-events.ts)，图片分析和自动审批须带 `agentRunId`、`turnId`、`stepId`、`callId`。标题生成不带这四项，压缩可带 `turnId`。

启动 flush 成功后才 dispatch；同一 attempt 至多一个终结，终结必须与启动身份匹配。失败或取消仍保留已报告用量；未终结和缺失字段保持未知。持久化失败不能触发第二次终结或重复 dispatch。未知 required codec 的读者按现有规则进入 browse-only；历史没有辅助事实时不从工具次数猜测请求与 Token。

Usage、轨迹和窗口分页分别消费辅助事实：每次尝试计一次请求，重试按 logicalRequestId 归组；轨迹保留父工具导航；分页请求偏移包含辅助启动，延迟加载父工具正文不裁掉辅助身份和用量。实现、测试与 Host 接线见[图片分析工具](../tool-system/agent-image-inspection-tool.md)。

## 6. 错误、取消与恢复

- Codec 缺失、Envelope 非法或 `seq` 断裂：fail closed，Journal 不提交该记录并报告结构化诊断。
- 请求失败但允许重试时，先写 `llm/retry`，经过检查点和等待后再写 `llm/retry-started`。两条记录用原 `requestId` 和同一 `retryId` 关联，随后在原 Step 内用新的 `requestId` 发起下一次尝试。等待中取消会以 `step/end(reason=aborted)` 收束，不开始下一次请求。已出现可观察增量时不自动重试。
- 终止重试或请求取消时，Loop 用 `assistant/message` 记录可用的部分内容、用量和 `finishReason`（`failed` 或 `aborted`），随后写 `step/end`。回合按失败或中止原因收束。异常清理只在没有未闭合请求和工具调用时给已打开的步骤补 `interrupted`，仍未闭合的关系交给恢复流程。实时片段不会逐条入库。
- 进程崩溃时 Provider 取物理有效前缀，Session 修复未闭合事件，任务账本先处理中断再按[重启条件](agent-task-run-lifecycle.md)决定是否续跑。进程内失败时，Loop 调用 `settleOpenTurnWork` 修复当前回合未结请求和工具，再自行关闭 Step 和 Turn。

[恢复模块](../../../packages/session/session-persistence/src/recovery.ts)对未结工具按 `callId` 检查 `tool-workflow/run-start`、`tool-workflow/agent-start` 和 `tool/code-dispatch-start`。任一存在就用 `tool/recovery-outcome` 记录 `outcome-unknown`，禁止自动重试。三者都没有则记录 `not-started`，允许按需重新执行。已结调用不重复补记。

- `session/end-seed` 只在正常 flush/dispose 路径写入，不能作为业务成功标志。保留事件原始时间并推进日志水位，关闭本身不改变会话的最近活动时间。

## 7. 表面投影

Surface node 是最小的模型可见历史节点；envelope 的 `surface` 是 append/replace 标记或 null，不是 UI 分类字符串。节点不在 `surface` 里再存一份，而是由 `@actspace/shared/runtime-v2` 的 `surfaceNode(event)` 从事件 `data` 推出（`user/message`、`assistant/message`、Inbox claim 取 `data.content`；`tool/result` 取 `modelOutput`，`isError = status !== "completed"`；`tool/recovery-outcome` 取 `data.content`；`surface/replaced` 取 `data.node`），详见 [对话内容只存一份](agent-spec-surface-derived.md)：

- `user`：用户可见输入消息；
- `assistant` 来自收束后的消息，旧日志中的片段不会单独创建历史消息。
- `tool-result`：脱敏后的工具结果和 artifact 摘要；
- 无模型历史变更的 turn/step/request 等事件使用 `surface: null`；Todo 等领域投影独立消费其事件。

CLI `run` 默认输出最终文本，`--jsonl` 才输出结构化流；显式持久化会话写 Journal，默认 ephemeral 不保存会话文件，诊断走 stderr。任何 Host 都可以从 Journal replay 重新生成投影，不依赖 live 通知是否到达。

## 8. 不变量

- `session/event` 只能在 Journal 接纳且 coordinator 入队后触发，通知丢失不破坏恢复。
- 任意 projection 只依赖 `surface` 标记、`surfaceNode(event)` 推出的节点和已提交事件，不读取 Agent Loop 私有状态。
- 对旧日志区分兼容读取、未知必需 codec 和非法记录，按 [Session Format v1](agent-spec-session-format-v1.md)处理。不做旧日志批量迁移。
