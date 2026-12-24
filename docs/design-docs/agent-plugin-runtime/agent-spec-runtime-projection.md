# ActSpace v2 Runtime Projection 规范

本文定义 Runtime 如何把 Session 与工具运行事实投影给固定 Desktop 与 CLI run：durable Session projection、live progress、runtime diagnostics、generic tool DTO 和 allowlisted renderer 的边界。实现可以调整 IPC channel、类名和缓存结构，但不得把三个平面重新混成一个事件流。

上位插件与固定前端兼容策略见[插件 Runtime ABI](./agent-spec-plugin-runtime-abi.md)；工具执行顺序、lease 和 ordered commit 见 [Tool Runtime ABI](./agent-spec-tool-runtime-abi.md)。公开类型在 [projection.ts](../../../packages/util/shared/src/runtime-v2/projection.ts)，实现在 `packages/core/runtime/src/projection/`。

## 1. 决策

ActSpace v2 前端不插件化。后端插件不能向 Desktop renderer 或 CLI Host 注入、安装或执行 JavaScript、React component、CSS、HTML、模板、动态 import URL 或本地模块路径。

固定前端必须能只依赖 generic DTO 完成所有核心工作流。专用 renderer 是可选增强，不是插件正确运行的前提。

## 2. 三个投影平面

### 2.1 Durable Session Projection

从已接纳的 Session Journal 前缀派生的可恢复视图，服务 Session 列表和历史、对话时间线和工具终态、reload 与冷启动、后台通知 Inbox 状态、导出和审计，以及 live stream 断线后的重新同步。用户任务队列读取 TaskSnapshot。

- 唯一事实来源是 Journal，不从 renderer state、内存 Tool object 或 diagnostics 反推；
- 相同 format / codec 集合和相同 Journal 前缀产生相同 generic projection；
- 每个 snapshot 声明 `throughJournalSeq`；
- terminal tool state 只在 ordered Journal commit 后出现；
- projection cache 可以删除并重建，不是第二份 Session 真相；
- 未知 required event、非法 payload 或 invariant failure 按 Session 兼容策略 fail-closed，不能静默跳过后继续执行。

「Durable Projection」是历史契约名称，不表示当前显示的全部前缀都已经 fsync。运行态投影可以达到 accepted 水位；可靠保存仍由 observation 的 durable 水位判断，持久化屏障失败不能靠展示成功掩盖。

Durable Projection 可以显示一个尚未终结的 call，因为 Journal 已经记录 tool call、approval 或 dispatch boundary；冷恢复必须再根据 durable facts 追加 repair，不能永远把历史尾部留成「正在运行」。

### 2.2 Live Progress

当前运行的有界、可丢失、可合并事件流：流式正文和思考、工具阶段、计数器和简短状态文本。它不是 Session 事实：

- 不承诺跨进程重启恢复，不写 Journal；
- 不能让模型看到新内容；
- 不能把 running 直接提升为 terminal truth；
- 可以合并或丢弃高频中间更新；
- 不得携带 credential、原始敏感 args、任意文件路径或未校验插件 payload。

链路和断线处理见第 6 节。

### 2.3 Runtime Diagnostics

描述产品运行环境，而不是 Session 对话事实：Profile / Bundle / Patch 解析、Loader 激活与关闭、被忽略的前端贡献、renderer hint 不受支持、lease 超时、Host capability 缺失、投影缺口、ephemeral Session、codec 降级和存储健康。

- 不进入模型 Context；
- 不作为 Session resume 的替代事实；
- 不混入 CLI `--json` 的业务结果；
- Desktop 可在诊断页展示，CLI 写 stderr 或显式 diagnostics 命令；
- 必须在进入日志、IPC 或 crash report 前统一脱敏。

## 3. 所有权

Plugin 只能贡献后端定义、执行结果和可选的 JSON-safe renderer hint。Host Adapter 负责传输和展示适配，不重新判断 Tool policy、不修补 Session、不改变 terminal state。

## 4. Generic Tool DTO

### 4.1 顶层合同

公开类型是 `RuntimeToolView`。状态有 `running`、`completed`、`failed`、`denied`、`aborted`、`not-started`、`outcome-unknown`。

- `schemaVersion` 描述 generic DTO schema，不复用插件版本或 definition version；
- `pluginId + name + callId` 在所有更新中保持不变；`agentRunId` 标识当前 Agent run，不是 Runtime process id；
- `running` 时 `phase` 必须非空，`finishedAt`、`durationMs` 和 `modelOutput` 为 `null`；terminal state 时 `phase` 为 `null`；
- 终态带 `finishedAt`。恢复补记时可无有效时长或工具输出，大型结果也可按需读取；
- `summary` 在所有状态都存在，必须是短、已脱敏、可直接 generic 展示的文本；
- `detail` 和 `artifacts` 使用空数组而不是 `undefined`；
- `failure` 可为空，不能只用它反推状态。未分发的恢复项没有失败对象，结果未知的恢复项带 `outcomeUnknown: true`；
- `renderer` 永远可删除；删除后 generic DTO 仍必须完整可用。

### 4.2 Duration

运行投影的 `startedAt` 取工具调用事件时间。普通终态的[投影转换](../../../packages/core/runtime/src/projection/tool-dto.ts)用结束与开始时间之差计算 `durationMs`，时间不可解析或差值为负时返回 `null`。[恢复补记](../../../packages/core/runtime/src/projection/durable-session.ts)使用恢复事件的时间作为 `finishedAt`，`durationMs` 为 `null`。

Running UI 可以用本地时间显示临时 elapsed，但不能把它写回 DTO。

### 4.3 Args summary

`argsSummary` 由 `createArgsSummary(args)` 只从参数生成：

- 按对象键序取前 32 个字段，值和整段文本按固定上限截断；
- 脱敏只靠[正则](../../../packages/core/runtime/src/projection/redaction.ts)：键名是 `authorization`、`api_key`、`secret`、`password`、`cookie`、`access_token` 等时整个值换成 `[REDACTED]`，值里形如 `sk-…`、`key-…`、`token-…` 的片段同样处理，绝对路径换成 `[PATH]`；
- 不读 definition schema，不支持插件声明字段 label 或敏感路径，也不转成工作区相对路径；
- summary 不用于恢复 executor args，也不能作为审计原始输入。

### 4.4 Model output

`modelOutput` 是该 call 最终进入 Session Surface、供下一次模型请求看到的 Tool result。它在 Core 归一化和脱敏后生成，Durable Projection 与模型历史引用同一个值，不维护第二份「UI 版结果」。

大文件、图片和二进制不以内联 base64 进入 DTO，使用 `artifact-ref`。Host 是否允许模型读取 artifact 由 Context / attachment policy 决定，renderer 打开 artifact 则由 Host artifact API 单独授权。

Denied、aborted 和 failed call 仍必须产生稳定、简短的 model output，避免下一次模型请求出现 dangling tool call。

### 4.5 Summary 与 detail

Detail block 只有 `text`、`code`、`key-value`、`list` 四种，generic renderer 必须原生支持全部。不允许任意 HTML、Markdown execution、style、callback、command 或嵌套 component tree。

`summary/detail` 是展示数据，不得影响 Agent Loop 的 model output 或工具成功判定。Detail 校验失败时丢弃非法 block，继续使用 summary/model output 的 generic fallback；不能因此重写已经提交的 Tool terminal state。

### 4.6 Artifacts

Artifact 由 Session-owned artifact store 管理。DTO 只暴露 opaque `artifactId` 和安全 metadata：

- 不暴露绝对路径、`file://` URL、可执行 command 或任意下载 URL；
- Desktop 通过 preload/main 的受控 artifact API 打开，CLI 通过显式 export/open 命令处理；
- artifact 缺失不改变历史 tool state，展示为 unavailable；
- digest 用于完整性，不作为 secret 的可逆替代；敏感 artifact 可以省略 digest。

### 4.7 Failure

`message` 是已脱敏的用户可见说明。原始 Error、stack、cause 和 stderr 不进入 generic DTO；它们只能进入受控、脱敏 diagnostics。

`outcomeUnknown: true` 时保留 `outcome-unknown` 状态，避免自动重试。核实外部结果后，用户显式重做会创建新 `callId`。

## 5. Tool 状态机

`running` 可以进入 `completed`、`failed`、`denied`、`aborted`，恢复时可以进入 `not-started`（分发前）或 `outcome-unknown`（结果不可得）。状态只能单调前进：

- terminal state 不得回到 `running`，terminal state 之间不得互相改写；
- 工具体结束后仍保持 `running`，直到 ordered Journal commit 成功；
- specialized renderer 不得拥有独立状态机；
- 迟到 progress、重复 terminal 和低于当前 Journal seq 的更新被忽略。

post hook/finalizer 异常记录在 `finalizerFailures`，不改写 executor 的成败；checkpoint 或终态提交失败阻断执行，不能伪造 durable terminal。Invalid arguments 可以从第一个可观察 snapshot 直接显示为 `failed`，不必先发一个 `running` frame。

## 6. Live Progress

实际链路：执行器调用 `reportProgress`，[createToolProgressReporter](../../../packages/host/agent-host/src/live-output.ts) 把它作为 `tool-progress` 事件发给该会话的 Host 观察者（`sessions.observe`），类型是 `HostToolProgress`（`packages/util/shared/src/host-protocol/events.ts`）。正文和思考的实时片段见[流式输出规范](agent-spec-live-assistant-stream.md)。

- 进度不落 Journal，Runtime 重启后不恢复；
- executor 只能更新自己的 `callId`；
- approval 状态由 Core / Host Broker 投影，插件不能伪造等待审批；
- 终态只通过 Durable Projection 发布，不由 progress 事件宣布；
- Host 通知带 `epoch` 和 `cursor`（`packages/host/agent-host/src/observation.ts`）。客户端发现 epoch 变了、cursor 有缺口或收到 `resync-required` 时，丢弃推测状态，按 Host observe 重新取快照和窗口，不修改 Journal。

`packages/core/runtime/src/projection/` 里的 `LiveProgressHub` 和 `RuntimeProjectionStream`（`cursor-stream.ts`）没有生产接线，不要接在它们上面。

## 7. Runtime Diagnostic

类型是 `RuntimeDiagnostic`。code 必须稳定，message 可以本地化。`details` 经过 key allowlist、深度/大小上限和 secret scanner；原始插件 config、credential、环境变量、完整 stack 和任意 Error object 不得跨 Host 边界。

同一重复问题应按 code + source + identity 做有界聚合，避免 renderer 或 stderr 被高频警告淹没。

## 8. Allowlisted renderer

### 8.1 Renderer hint 只是数据

插件可以在结果里提供 renderer hint（`id`、`schemaVersion`、`props`）。[projectRendererHint](../../../packages/core/runtime/src/projection/tool-dto.ts) 只有在 `id` 在当前 Host 的 allowlist 里、版本一致、props 是 JSON 且通过该条目的 `validate` 时才保留它，并对 props 再做一次脱敏。不满足时 `renderer` 为 `null`，不记诊断，generic DTO 其他字段不变，工具插件、Session resume 和 Agent Loop 不因此失败。

### 8.2 构建时 allowlist

Allowlist 由 ActSpace 产品代码拥有：服务端在 `apps/cli/src/runtime-v2/host.ts` 的 `rendererAllowlist` 登记（类型 `RendererAllowlistEntry`，目前只有 `computer_use` 一项）。

组件永不来自插件包、Session、Profile、Bundle、Patch、网络或用户目录。插件不能通过 props 传函数、事件 handler、HTML、CSS、模块地址、命令或协议 handler。

### 8.3 Generic fallback 是主合同

Generic fallback 至少展示工具名和状态、脱敏后的 args summary、运行阶段或终态用时、summary 和 detail、model output、artifact 列表、failure message 和 `outcomeUnknown` 警示。

Specialized renderer 可以改善布局，但必须保留相同 state、failure 和 artifact 语义。它不能隐藏 denied / failed / aborted，也不能触发未经 Host API 审批的副作用。

### 8.4 Tool renderer 不存在 required 模式

Tool renderer hint 永远是可选增强，不能声明 required。一个后端工具若离开专用 renderer 就无法正确使用，说明其 generic result contract 不完整，不得进入 v2 Tool ABI。

插件 manifest 的 `frontend.required=true` 按[插件 Runtime ABI](./agent-spec-plugin-runtime-abi.md)第 10 节处理：固定前端 Host 把该插件判为不兼容。这个声明不会让 Host 装载插件前端代码，也不能把某个 renderer hint 提升成 required。任何 renderer module、script、style 或 HTML contribution 都不属于 Tool Projection ABI。

## 9. Host 映射

### 9.1 Desktop

- 本机独立服务持有 BootedRuntimeProfile 和投影。Electron main 不装配 Runtime，只经 Host 协议订阅（`sessions.observe`）再转给 renderer；
- preload 暴露 typed、窄化、可取消的 snapshot / stream IPC；
- renderer 不接触 Cordis Context、Session 文件、artifact 路径或 executor；
- renderer reload 重新读取 observation，不依赖旧 React state 恢复；
- allowlisted component crash 时 Error Boundary 回退 generic renderer。

### 9.2 CLI run

- 默认 stdout 只输出最终 Agent 文本；
- `--json` 输出 invocation final result，可以包含最终 durable tool projections，但不混入 diagnostics；
- [CLI 的 `--jsonl` 输出](../../../apps/cli/src/cli.ts)每行一个对象，实时事件行写作 `{ type: "runtime_event", event }`，最终结果行写作 `{ type: "run_result", result }`。先按外层 `type` 区分，再读取内层负载；
- diagnostics 写 stderr；
- 非 TTY 环境不输出 spinner、颜色控制字符或未结构化 progress。

### 9.3 Host 一致性

Desktop 与 CLI run 可以有不同排版，但不能改变 DTO 状态、failure code、model output、Journal cursor 或是否允许执行。

## 10. 失败、取消、卸载与恢复

### 10.1 Projection failure

| 失败 | 行为 |
|---|---|
| specialized renderer 未知或 props 非法 | generic fallback；Session 与工具结果保持有效 |
| live progress 丢失或乱序 | 丢弃推测状态，重新 snapshot；不修改 Journal |
| generic projector 遇到 unknown ignorable event | 保留 raw event、标记 degraded、跳过该 event 的扩展 projection |
| generic projector 遇到 unknown required event | 允许 raw browse/export，阻止 resume / 新写入 |
| known core event 无法形成合法 generic DTO | 标记 corruption / Core invariant failure，阻止继续执行 |
| artifact 缺失 | DTO 保持原 artifact ref，Host 显示 unavailable |

### 10.2 取消

- 取消通常得到 `aborted`，人工审批环节也可能返回 `denied`。显式结果未知的取消优先显示 `outcome-unknown`。行为见[工具终态](agent-spec-tool-runtime-abi.md)第 9 节。
- 已经提交的终态不因后续取消而改写。远端执行器报告的审批或策略拒绝可由[工具投影](../../../packages/core/runtime/src/projection/tool-dto.ts)映射为 `denied`。

### 10.3 插件卸载与 Runtime restart

- registration draining 不删除已提交的 durable projection；
- in-flight call 继续显示原 `pluginId/name/callId`，并由 captured lease 使用旧 executor；
- 新 Runtime instance 的 registration 不接管旧 call，也不能发送旧 call 的 progress；旧 call 必须先由原 Runtime settle，或在 cold recovery 中追加保守终态；
- 卸载后历史 Session 仍可 generic browse，因为 DTO 和 Journal codec 不依赖 React plugin；
- 若 required Event Codec 缺失，按 Session codec 规则阻止 resume，但 generic raw browse 仍可用；
- lease timeout 是 Runtime diagnostic，不把工具伪装成 `aborted`。只有执行结果可确认时才提交 terminal state。

### 10.4 Cold recovery

Runtime 重启后不恢复旧 live progress。按[事件模型](agent-spec-dsh-event-model.md)第 6 节的分发标记分类。未分发时，`tool/recovery-outcome` 的 `not-started` 原样投影为「未执行」。已分发但无结果时，`outcome-unknown` 原样投影为「已开始，结果未知」。已结调用保留原状态，不再补记。修复只追加事实，完成后再由 Journal 重建投影。

## 11. Redaction 合同

三个平面都执行 fail-closed redaction：

| 平面 | 允许内容 | 禁止内容 |
|---|---|---|
| Durable Session Projection | Core-redacted model output、args summary、safe detail、artifact ref | credential、Host handle、绝对 secret path、原始 Error object |
| Live Progress | 简短 phase/message/counter | raw args、stdout dump、环境变量、任意插件 JSON |
| Runtime Diagnostics | allowlisted structured details、稳定 code | secret config、完整 credential ref resolution、未经清洗 stack/cause |

- renderer props 再次经过与 generic DTO 相同或更严格的 redaction，不能恢复 generic DTO 已删除的 secret；
- specialized renderer 不能请求 raw args 或 raw executor result；
- diagnostic message 不得通过字符串拼接带入插件 config 或 Error dump；
- artifact 内容不随 DTO 自动读取，必须经过 Host artifact authorization；
- redaction 失败时丢弃可选 detail/progress/renderer props；若失败字段属于 model output 或核心 terminal identity，则 terminal commit fail-closed。

## 15. 读取实现与独立水位

### 水位

Journal 是唯一事实源。Projection、Global Index、Window Index 和 Client store 都必须可删除、可重建，不能参与 Agent resume 或 canonical export。

`RuntimeSessionObservation.watermarks` 集中记录各读模型的水位。类型见[共享投影定义](../../../packages/util/shared/src/runtime-v2/projection.ts)。

```text
acceptedThroughSeq   当前进程已接受的 Journal prefix
durableThroughSeq    会话句柄的 durableSeq，缺失时取 projectionThroughSeq
projectionThroughSeq Session Projection 覆盖的 prefix
windowThroughSeq     当前 Window observation 的尾部
indexGeneration      全局索引发布代次，当前固定为 null
```

[会话控制器](../../../packages/core/runtime/src/session/session-controller.ts)在没有对应读数时会用投影进度填充接受和持久化水位。单看这两个数值无法确认临时会话是否落盘。对外承诺持久化的接口必须等到存储完成 flush。

### Global Aggregate

会话的 `updatedAt` 从 `createdAt` 起算，按日志顺序取最后一个非 `session/end-seed` 事件的时间。收尾记录仍推进 `throughJournalSeq`。Runtime、客户端增量、列表索引与转录的最后活动时间遵循同一规则，正常退出不会把旧会话移到顶部或标成未读。列表投影 v2 在首次读取旧索引时按会话分批重建，保留使用统计游标。

Global Index 保存每个 Session 的摘要贡献，并用新水位替换旧贡献。它不保存完整消息，也不参与 Agent resume。用量统计由独立服务查询派生索引，追赶与有界回退见[存储设计](../core-data-storage-design.md)第 15、16 节。

全局摘要字段以 [`RuntimeGlobalSessionSummary`](../../../packages/util/shared/src/runtime-v2/projection.ts) 为准。必填项包括会话身份、日志水位与摘要版本、时间、工作区根目录、Profile、`agentForm`、标题、置顶和归档状态、已完成轮数、用量、访问状态及可为 `null` 的 `lineage`。工作树、模式与修订号、工程师标记、归属 Agent 和 Space 等是可选信息。

Usage 页面还需要按日、模型、请求状态的活动 bucket；不能只保存 total token/cost。未知费用、币种和失败请求必须保留。

[索引](../../../packages/session/session-projection-cache/src/global-index.ts)按会话保存 `throughJournalSeq`。写入摘要时只拒绝序号更小的更新，同一序号可以覆盖。索引写入失败不阻塞 Journal 追加与恢复，删除索引后可从会话投影重建。

[摘要缓存](../../../packages/session/session-projection-cache/src/summary-store.ts)文件不可读、格式版本或缓存键不匹配时，整份缓存失效。首次构建全局索引时，Runtime 枚举会话，优先为未打开且 Journal 指纹匹配的会话复用摘要。已打开或未命中的会话走 `readModel`。冷启动读取多少 Journal 取决于缓存命中情况。

### Session Projection Registry

Host Registry 是完整 Session Projection 的唯一生产驱动器。领域只注册纯 definition，不自行维护第二份完整状态。

已注册的 key 在 [Session 投影](../../../packages/session/session-projection/src/facts.ts)（`modelSelection`、`permissionMode`、`sessionGrants`、`metadata`、`delegations`、`sessionStats`、`providerUsage`、`pendingInbox`）、[Runtime 投影](../../../packages/core/runtime/src/projection/durable-session.ts)（`agentMode`、`surface`、`tools`、`workspaceRoot`、`updatedAt`、`ownerAgentId`、`contextEstimate`）和 Todo 插件（`todos`）。加新领域前先查这三处，不重复造 reducer。`contextEstimate` 的折叠规则见[请求记录规范](agent-spec-request-record.md) §6.3。

Goal 不预建空 key。没有 producer 和 Journal event 时，Goal 是能力缺失，不是空值。

每个领域状态只有一个 canonical reducer。Todo 必须按 todoId 合并 `items[]`，使用每个 item 的 revision，保留未出现在本次写入中的 Todo 和 cancelled 状态。

Definition 必须满足：

- `init/apply/view` 同步、确定性、JSON-safe；
- 不相关事件返回相同 state reference；
- reducer 不原地修改已提交 state；
- `stateVersion` 变化使旧 checkpoint 失效；
- view 是 detached、脱敏、不可变的公开值；
- full replay 与 incremental apply 结果一致；
- 可选的 `applyMany(state, events)` 一次折叠一串事件：返回值必须等于从 `state` 起对 `events` 逐条 `apply` 的结果，逐条会抛错的事件串它也要抛错。`apply` 每次都要复制整份 state 的 reducer 才需要它。

`providerUsage` 由 [Session 投影](../../../packages/session/session-projection/src/facts.ts)注册，当前 `stateVersion=3`。除主请求终态，还处理 `llm/retry` 和 `llm/auxiliary-end`。Step 收尾释放关联状态，已知零费用与未知费用分开处理。检查点版本不符时重建。

### Window Presentation

Runtime 返回有界事件窗口。Host 为远端调用限制窗口大小，客户端分别构建聊天、轨迹和工具卡片的展示投影。

窗口类型是 `RuntimeEventWindow`。读取窗口时按调用入口区分预算。`maxWindowBytes` 实际按 `JSON.stringify` 的字符串长度计算。

- [Runtime 直接读取](../../../packages/core/runtime/src/session/session-controller.ts)默认每页最多 20 轮，事件上限 2,000，序列化长度默认上限 2,000,000。调用方可降低预算，至少保留一条事件。
- [Host 会话插件](../../../packages/host/agent-host/src/plugins/sessions.ts)对 `sessions.observe` 和 `sessions.page` 设定 100 条事件、262,144 个字符串单元的预算。`sessions.page` 可进一步下调。桌面端经该接口读取时使用这组限制。
- 读取历史页时，若未指定 `afterSeq` 且未要求完整工具详情，已定稿消息的旧 `assistant/chunk` 会在计算预算前剔除。起点之前最近的 `request/system-prompt` 和 `request/tools` 会补在页首，供轨迹恢复该页开头的请求上下文。这两条补充记录不占分页预算，详见[请求记录规范](agent-spec-request-record.md)第 7 节。
- 超大 Turn 可以在 Turn 内续页；
- 当前 `support` 只包含可用的 `surface.replaceGeneration` 和本窗口内按 `callId` 分组的 `tool-call` 事件序号。调用方不能假定已包含请求关系或跨页关联。
- 当前 `deferredDetails` 只生成 `kind: "tool"`，按 `sessionId` 与 `callId` 读取完整工具详情。共享类型预留的 `artifact` 引用尚未在这里生成。
- prepend、append、replace 按 seq 和 message/call identity 去重；
- 加载历史页不能修改 Session Projection 的 title、todo、usage 或 activity。

Chat 读取 Surface 和 Host facts；Trajectory 保留 raw events、source、surface 和绝对 seq；Tool Card 读取结构化 args/result/detail，不解析模型文字推断后台任务。

### Observation 与缓存

Host 已提供一次性 observation，避免 Desktop 先读 snapshot、再读 events、最后自行猜测一致性：

`RuntimeSessionController.readObservation` 调用一次 `readProjection`，将返回值中的投影、水位和窗口组装成 observation。Renderer 使用同一次读取的数据，避免自行拼接不同时间的快照与事件。

Projection 和 window 必须来自同一读取切面。并发 append 时整体重试或明确进入下一次 observation。

Session Projection Cache 保存 reducer state、stateVersion、checkpoint seq、pending transaction 和逻辑事件索引；Global Session Index 是从所选 Provider 重建的内存摘要，Journal 没变的 Session 重建时直接用跨运行保留的摘要；Usage 保持自己的派生缓存。冷读与缓存预算见[存储规范](agent-spec-session-core-persistence-separation.md#5-冷读与缓存)，不读取旧磁盘 checkpoint。

### Registry 原子提交与恢复

`packages/session/session-projection/src/registry.ts` 是唯一 Host registry。所有 definition 成功后才提交新状态与水位；checkpoint 保存内部 reducer state 而非展示 value。`replayTail` 先验证尾部连续性，再折叠有效事务与 pending，不生成中间 view 或实时通知；实时事件走 apply。未知 required 事件不伪装成可写会话。

Runtime 完成 definition 注册后调用 `seal()`，不保留第二份完整重放正文，只保留最近 512 条事件指纹和 pending transaction。已知重复幂等；冲突或超过保留范围、无法证明一致的旧重复要求 resync。未封口 registry 为兼容晚注册仍可保留历史，不能把生产封口行为泛化为所有实例。`checkpoint` 是派生状态对象，不表示启用了新的 JSON 检查点文件。

回放（`sync`、`replayTail`、晚注册时重建）不发布中间 view，按 definition 折叠整串事件：给了 `applyMany` 的整串一次拿到，没给的逐条 `apply`。实时事件仍然逐条走 `apply`。`surface` 和 `tools` 给了 `applyMany`，回放一个会话的用时不随工具调用次数的平方增长（`packages/core/runtime/src/projection/read-model-replay.scale.test.ts`）。任何一个 definition 抛错时 cell 保持原样。

Runtime 的 SessionReadModel 组合 Surface、tool lifecycle、workspaceRoot、updatedAt 和 contextEstimate；昂贵预览按语义输入复用，不能用累计 token 代替当前占用，也不虚构缺失模型容量。

`RuntimeSessionController.readProjection` 返回全会话水位、snapshot/values、window、activeMessageIds 和 deferredToolCalls。用户 Task 消息可以位于 turn/start 前；历史页尾不能覆盖最新 facts。大工具传输裁剪不修改 Journal 原文；完整导出不得只复制已加载页。

[ClientSessionStore](../../../packages/client/client/src/sessions/session.ts)按会话和历史代管理快照、窗口和实时显示，请求代数用于拦截迟到的读取。整包与已有快照同水位且已有投影非空时，值冲突会标记 `stale` 和 `liveGap`。单项更新允许同水位覆盖，已处理的 Journal 更新可以直接忽略。编辑回退后按新历史重置，见[投影水位与会话隔离](../../learnings/2026-08/20260830-session-projection-revision-and-client-store.md)。

Desktop main 负责传输和实时适配，服务判断权限。聊天、轨迹与工具卡片共用会话数据，各自展示。

轨迹怎样展示请求上下文和子智能体，见[轨迹视图规范](../frontend/front-轨迹视图规范.md)。
