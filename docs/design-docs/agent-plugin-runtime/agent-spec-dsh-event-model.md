# DSH 风格 Session 事件模型

> [Session 事件持久化重构](agent-spec-session-core-persistence-separation.md)的核心行为已实现。Journal 接纳后先交给 persistence coordinator，再发布 observer 通知；`flush` 是独立 durability barrier。


> 14 个核心事件与默认 Loop 已实现（2026-11-06 新增 `request/system-prompt`、`request/tools`，见[请求记录规范](agent-spec-request-record.md)）；最终 CLI retry/error 已有真实 HTTP fixture 定向证据。seq 描述以当前 codec / Session Format v1 为准。

本文定义 ActSpace 重构后的 Session 事实流。目标是把 DeepSeek Harness（DSH）已经验证的事件分层、顺序和可重放语义作为新的核心模型；不保留旧 ActSpace 事件名称或兼容分支。当前 CLI 只实现一次无头 `run`，`chat` 不在本轮范围内。

## 1. 依据与边界

当前事件词汇与 envelope 以 ActSpace `packages/session/session-journal/src/core-codecs.ts`、默认 Agent Loop 和 [Session Format v1](agent-spec-session-format-v1.md)为准；归 core 所有的事件每种 `data` 的 TypeScript 形状在 `packages/util/shared/src/runtime-v2/core-events.ts` 的 `CoreEventDataMap`，写入只经 `coreEvent()`（`pnpm check:core-events` 检查）。以下保留设计时的参考资料顺序，不覆盖当前实现：

1. DSH 外部参考快照中 session `types.ts` 与 agent-loop `agent.ts` 的源码行为（外部仓库路径，不在本仓库）；
2. `tmp/deepseek-harness/docs/persistence-catalog.md` 的持久化目录；
3. 事实 / 干预 / 通知三平面的整理（结论已并入本文 §3，原始笔记不入库）；
4. 当前 ActSpace 工具执行器的行为测试和实现。

本文只规定 Session 事件、重放和事件到 UI/通知的投影。Cordis 插入点见 [Agent Loop 插入面](./agent-spec-cordis-event-abi-and-eventhub-retirement.md)，工具内核与可替换外壳见 [Tool Runtime Boundary](./agent-spec-tool-runtime-boundary.md)。

## 2. 三个事件平面

| 平面 | 标记 | 目的 | 是否进入 Session JSONL |
|---|---|---|---|
| 持久化事实 | `[S]` | 可重放、可恢复、可审计的唯一事实源 | 是，按 `seq` 追加 |
| Agent Loop 干预 | `[I]` | Cordis waterfall/serial 的运行时插入点 | 否；干预结果通过 `[S]` 事实体现 |
| 通知 | `[N]` | 低延迟 UI、宿主和观测订阅 | 通常否；`session/event` 在内存接纳并进入持久化队列后广播 `[S]` |

`[I]` 事件不能悄悄改变已提交事实；任何改变都必须在后续持久化事件中可见。`[N]` 事件丢失不影响 Session 恢复，通知消费者必须能从 `[S]` 重建状态。

## 3. 14 种核心持久化事件

Todo 新事件为 `plugin/actspace.todo/todo-write`，owner 为 `actspace.todo`，required / version 1。旧 required `todo/write` 没有兼容 Codec，会产生 `UNKNOWN_REQUIRED_CODEC` 并进入 browse-only；详见 [工具边界](agent-tool-plugin-boundaries.md)。

以下 14 种为当前 ActSpace Core Journal 的持久化核心。Todo 已移入插件领域事件。表中数据列说明用途，不是完整 wire schema；Surface 列描述展示语义，实际 envelope 使用下面定义的 operation/null：

| 事件 | 写入时机 | 关键数据 | Surface |
|---|---|---|---|
| `turn/start` | 一轮开始 | `turnId`, `agentId`, `inputMessageId` | internal |
| `turn/end` | 一轮结束 | `turnId`, `status`, `reason`, `usage` | internal |
| `step/start` | 每个模型/工具步骤开始 | `turnId`, `stepId`, `attempt` | internal |
| `step/end` | 步骤完成或失败 | `stepId`, `status`, `reason`, `usage` | internal |
| `user/message` | 用户输入或 Agent 注入的用户消息 | `messageId`, `content`, `source` | user |
| `assistant/chunk` | 仅旧会话：LLM 流式增量（2026-11 起不再写入，只读兼容，见[流式输出规范](agent-spec-live-assistant-stream.md)） | `messageId`, `chunkIndex`, `delta`, `finishReason?`, `usage?` | assistant |
| `assistant/message` | 一次模型调用结算（完成 / 失败 / 中断） | `messageId`, `content`, `sourceEventSeqs`, `usage`, `finishReason`, `firstTokenAt?` | assistant |
| `tool/call` | 模型请求执行工具 | `toolCallId`, `name`, `arguments`, `stepId` | internal |
| `tool/result` | 工具执行完成 | `toolCallId`, `status`, `output`, `artifacts`, `error?` | tool-result |
| `request/header` | 请求头部快照 | `requestId`, `model`, `provider`, `headers`（已脱敏） | internal |
| `request/system-prompt` | 本次系统提示词与日志里最近一条不同时才写，位于 header 与 context 之间 | `requestId`, `digest`, `sections`, `modelFacts`, `contributorProvenance` | internal |
| `request/tools` | 本次工具与日志里最近一条不同时才写，位于 header 与 context 之间 | `requestId`, `digest`, `tools` | internal |
| `request/context` | 每次请求的小快照（schemaVersion 3）；不含对话、提示词、工具和估算 | `requestId`, `snapshot.{systemPromptDigest, toolsDigest, prepared, requestOptions, contextModel}` | internal |
| `session/end-seed` | Session 关闭前的确定性收尾种子 | `sessionId`, `lastSeq`, `reason` | internal |

正常响应即使没有任何content block，也必须在step/end之前写入唯一assistant/message，保留requestId、空content、finishReason和真实usage。正文为空不能省略请求终态，否则请求仍开放并违反Session收尾不变量；不得填造占位正文来替代该事实。

### 3.1 正常无工具顺序

```mermaid
sequenceDiagram
    participant A as Agent Loop
    participant J as Session Journal
    participant N as Notification Bus
    participant L as 实时通道
    A->>J: turn/start
    A->>J: step/start
    A->>J: user/message
    A->>J: request/header
    A->>J: request/system-prompt（变化才写）
    A->>J: request/tools（变化才写）
    A->>J: request/context
    A-->>L: 流式片段 × N（不进 Journal）
    A->>J: assistant/message
    A->>J: step/end
    A->>N: session/event (accepted, queued)
    A->>J: turn/end
    A->>J: session/end-seed (close only)
```

生产用户输入由 TaskLedger 接纳并在领取时写入 `user/message`，可以位于 `turn/start` 之前。Loop 检查已有 messageId，避免重复追加；只有没有预先提交消息的直接 Loop 调用，才在 turn/start 后补写。上图表示直接 Loop 路径，不能作为所有 Host 的唯一事件顺序。

### 3.2 含工具的多步骤顺序

```mermaid
flowchart TD
    T0[turn/start] --> S0[step/start]
    S0 --> U[user/message]
    U --> H[request/header]
    H --> C[request/context]
    C --> M[assistant/message]
    M --> Call[tool/call]
    Call --> Result[tool/result]
    Result --> S1[step/end]
    S1 --> Next{继续本轮?}
    Next -- 是 --> S2[step/start]
    S2 --> H
    Next -- 否 --> Stop[agent/turn-stopping 干预]
    Stop --> End[turn/end]
```

主循环的一次模型请求对应一个 `step`。工具调用完成后，如果主模型需要继续生成，则开启新的 `step`；重试仍属于同一 `step`，通过扩展事件记录，而不是伪造新的 `turn`。工具内部的辅助模型请求归属既有父工具与 Step，使用独立辅助生命周期，不新建主循环 Step。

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

`seq` 只由 Journal 分配，调用方不得自行生成。2026-09-09 按当前 codec、Journal 和 [Session Format v1](agent-spec-session-format-v1.md) 校准起点；此前从 1 开始的描述是文档错误，本次不修改任何事件或用户数据。`provenance.sourceEventSeqs` 用于把收束后的 `assistant/message` 链回它所聚合的 chunk；任何 projection 都可以依此去重和重建。

Journal 的 append 是唯一逻辑提交点：先校验 codec 和序号并接纳到内存，再由 coordinator 接收入队，随后发布 `session/event` 通知。`append` 不承诺已经落盘；`flush(throughSeq)` 成功才证明对应连续前缀 durable。通知失败不得回滚事实或阻断 coordinator。

## 5. DSH 持久化扩展目录

12 种事件是核心，不代表持久化目录只有 12 种。ActSpace 预留并实现 codec/replay 的扩展分类如下：

| 分类 | 事件 |
|---|---|
| LLM 重试 | `llm/retry`, `llm/retry-started` |
| 辅助 LLM 请求 | `llm/auxiliary-start`, `llm/auxiliary-end` |
| 压缩 | `compaction/start`, `compaction/summary`, `compaction/prune`, `compaction/end` |
| 审批与权限 | `permission/asked`, `permission/decided`, `permission/mode-set`, `permission/scope-denied` |
| Hook 与命令 | `hook/invoked`, `hook/result`, `command/run`, `command/done` |
| 工具工作流 | `tool-workflow/agent-start`, `tool-workflow/agent-end`, `tool-workflow/run-start`, `tool-workflow/run-end`, `tool/code-dispatch-start`, `tool/code-dispatch` |
| Agent 与协作 | `agent/inbox/spliced`, `subagent/descriptor`, `agent-preset/selected` |
| 计划与运行模式 | `plan/mode`, `sandbox/mode`, `goal/change`, `schedule/change` |
| Session 与用户反馈 | `session/title`, `session/title-llm-request`, `feedback/record` |
| 外部请求 | `web/deepseek-search-llm-request` |

`goal/change` 和 `schedule/change` 本轮只建立 codec、replay 和未知事件治理；当前没有 Goal/Schedule producer，不因提前建模而虚构运行时能力。扩展事件不能改变 14 种核心事件的含义。完整目录（含模式、委派、恢复及 Task 插件事件）以 codec 和[生成矩阵](agent-contract-matrix.generated.md)为准。

### 5.1 明确删除的旧事件

以下旧 ActSpace 名称不再存在，也不提供兼容读取：

- `turn/started`, `turn/completed`, `step/started`, `step/completed`；
- `request/snapshot`（已删除）；
- 旧的持久化 `llm/chunk`、`llm/usage`、`llm/error`、`llm/aborted`；当前同名 `llm/chunk` 仅是非持久化增量通知；
- 任何把工具权限、审批或 UI 临时状态冒充核心事件的旧名称。

主循环请求的 usage、finish、error、abort 都归入 `assistant/message`（含首 token 时间 `firstTokenAt`）、`step/end`/`turn/end` 的结构化字段；重试用 `llm/retry*` 扩展事件表达。辅助请求使用下述独立事实，不污染主请求用量。

失败回合在 `turn/end(reason=failed)` 的可选 `failure` 中保存脱敏、有界原因；live 与恢复后的 UI 使用同一失败信息。旧记录缺少该字段时展示明确的通用失败提示，`agent/error` 仍是通知，不要求成为独立 Journal 事件。

### 5.2 辅助请求生命周期

首次接入 `inspect_image`。`llm/auxiliary-start` 与 `llm/auxiliary-end` 为 required codec，均使用 `surface: null`；启动必须引用既有的父工具及对应 Turn/Step/Run。`logicalRequestId` 标识一次逻辑调用，`attemptId` 标识一次真实 dispatch，并使用 Prepared Call 的实际 route/model/requestId。重试的尝试编号递增，不能借用其他逻辑调用或父工具的身份。

启动 flush 成功后才 dispatch；同一 attempt 至多一个终结，终结必须与启动身份匹配。失败或取消仍保留已报告用量；未终结和缺失字段保持未知。持久化失败不能触发第二次终结或重复 dispatch。未知 required codec 的读者按现有规则进入 browse-only；历史没有辅助事实时不从工具次数猜测请求与 Token。

Usage、轨迹和窗口分页分别消费辅助事实：每次尝试计一次请求，重试按 logicalRequestId 归组；轨迹保留父工具导航；分页请求偏移包含辅助启动，延迟加载父工具正文不裁掉辅助身份和用量。实现、测试与 Host 接线见[图片分析工具](../tool-system/agent-image-inspection-tool.md)。

## 6. 错误、取消与恢复

- Codec 缺失、Envelope 非法或 `seq` 断裂：fail closed，Journal 不提交该记录并报告结构化诊断。
- LLM 请求错误：在同一 `step` 内先写 `llm/retry-started`，重试结果写 `llm/retry`；重试耗尽后写 `step/end(status=error)` 和 `turn/end(status=error)`，通知面发 `agent/error`。
- 用户取消或 Host abort：停止流式消费，保留已写入 chunk，写收束的 `assistant/message`（如可形成）及 `step/end/turn/end(reason=aborted)`。
- 进程崩溃：Provider 处理物理有效前缀，Session 业务根据未闭合 Turn/Step/Tool 追加恢复事实；TaskLedger 把未结束 Run 标为中断并暂停队列，不恢复旧 Loop 内存或自动从新 Step 继续。
- `session/end-seed` 只在正常 flush/dispose 路径写入，不能作为业务成功标志。保留事件原始时间并推进日志水位，关闭本身不改变会话的最近活动时间。

## 7. 表面投影

Surface node 是最小的模型可见历史节点；envelope 的 `surface` 是 append/replace 标记或 null，不是 UI 分类字符串。节点不在 `surface` 里再存一份，而是由 `@actspace/shared/runtime-v2` 的 `surfaceNode(event)` 从事件 `data` 推出（`user/message`、`assistant/message`、Inbox claim 取 `data.content`；`tool/result` 取 `modelOutput`，`isError = status !== "completed"`；`tool/recovery-outcome` 取 `data.content`；`surface/replaced` 取 `data.node`），详见 [对话内容只存一份](agent-spec-surface-derived.md)：

- `user`：用户可见输入消息；
- `assistant`：收束后的 Assistant 消息；chunk 保留为 Journal 事实，不单独创建完整历史消息；
- `tool-result`：脱敏后的工具结果和 artifact 摘要；
- 无模型历史变更的 turn/step/request 等事件使用 `surface: null`；Todo 等领域投影独立消费其事件。

CLI `run` 默认输出最终文本，`--jsonl` 才输出结构化流；显式持久化会话写 Journal，默认 ephemeral 不保存会话文件，诊断走 stderr。任何 Host 都可以从 Journal replay 重新生成投影，不依赖 live 通知是否到达。

## 8. 非目标与验收门

本轮不做：Session 数据迁移、旧事件兼容、CLI chat、Goal/Schedule 业务 producer、工具具体 executor 重写。

设计完成的验收条件：

1. 14 种核心事件有唯一 codec、schema、golden JSONL 和 replay 测试；
2. 无工具、含工具、重试、错误、取消五种顺序都能由 `seq` 重放；
3. 扩展目录中的 codec 不影响核心事件，未知扩展按策略记录诊断或 fail closed；
4. `session/event` 只能在 Journal 接纳且 coordinator 入队后触发，通知丢失不会破坏恢复；
5. 任意 projection 只依赖 `surface` 标记、`surfaceNode(event)` 推出的节点和已提交事件，不读取 Agent Loop 私有状态；
6. 新格式从空 Session 开始，旧 Session 文件明确视为不可读。
