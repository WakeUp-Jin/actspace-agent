# ActSpace v2 Runtime Projection 规范

> v2 公共契约基线。
>
> 本文定义 Runtime 如何把 Session 与工具运行事实投影给固定 Desktop 与 CLI run。它收口 durable Session projection、live progress、runtime diagnostics、generic tool DTO 和 allowlisted renderer 的边界。实现可以调整 IPC channel、类名和缓存结构，但不得把三个平面重新混成一个事件流。

上位插件与固定前端兼容策略见 [插件 Runtime ABI](./agent-spec-plugin-runtime-abi.md)；工具执行顺序、lease 和 ordered commit 见 [Tool Runtime ABI](./agent-spec-tool-runtime-abi.md)。

## 1. 决策

ActSpace v2 前端不插件化。后端插件不能向 Desktop renderer 或 CLI Host 注入、安装或执行 JavaScript、React component、CSS、HTML、模板、动态 import URL 或本地模块路径。

两个 Host 复用同一套 Runtime Projection 语义：

```text
Session Journal --------------> Durable Session Projection
In-process execution ---------> Live Progress
Boot / Cordis / Host runtime --> Runtime Diagnostics

                                      |
                                      v
                           Desktop / CLI Host Adapter
                                      |
                    generic rendering + built-in allowlist
```

固定前端必须能只依赖 generic DTO 完成所有核心工作流。专用 renderer 是可选增强，不是插件正确运行的前提。

## 2. 三个投影平面

### 2.1 Durable Session Projection

Durable Session Projection 是从已接纳的 Session Journal 前缀派生的可恢复视图。它服务：

- Session 列表和历史浏览；
- 对话时间线和工具终态；
- Desktop reload、CLI resume 和冷启动；
- 后台通知 Inbox 的 pending / claimed / discarded 状态；用户任务队列读取 TaskSnapshot；
- canonical export、审计和测试；
- live stream 断线后的重新同步。

它必须满足：

- 唯一事实来源是 Journal，不从 renderer state、内存 Tool object 或 diagnostics 反推；
- 相同 format / codec 集合和相同 Journal 前缀产生相同 generic projection；
- 每个 snapshot 声明 `throughJournalSeq`；
- terminal tool state 只在 ordered Journal commit 后出现；
- projection cache 可以删除并重建，不是第二份 Session 真相；
- 未知 required event、非法 payload 或 invariant failure 按 Session 兼容策略 fail-closed，不能静默跳过后继续执行。

“Durable Projection”是历史契约名称，不表示当前显示的全部前缀都已经 fsync。运行态投影可以达到 accepted 水位；可靠保存仍由 observation 的 durable 水位判断，持久化屏障失败不能靠展示成功掩盖。

Durable Projection 可以显示一个尚未终结的 call，因为 Journal 已经记录 tool call、approval 或 dispatch boundary；冷恢复必须再根据 durable facts 追加 repair，不能永远把历史尾部留成“正在运行”。

### 2.2 Live Progress

Live Progress 是当前 Runtime instance 的有界、可丢失、可合并事件流，用于：

- streaming text / reasoning；
- 工具 validation、approval wait、queue、body 和 finalizing 阶段；
- 百分比、计数器和简短状态文本；
- 当前 run 的响应式 UI。

Live Progress 不是 Session 事实：

- 不承诺跨进程重启恢复；
- 不能让模型看到新内容；
- 不能把 running 直接提升为 terminal truth；
- 可以 coalesce 或 drop 高频中间更新；
- 不得携带 credential、原始敏感 args、任意文件路径或未校验插件 payload；
- 每个事件带 `runtimeInstanceId`、递增 `liveSeq` 和最近观察到的 `throughJournalSeq`。

Host 发现 `runtimeInstanceId` 变化、`liveSeq` 缺口或 buffer overflow 时，必须丢弃推测状态并重新读取 Durable Session Projection。

### 2.3 Runtime Diagnostics

Runtime Diagnostics 描述产品运行环境，而不是 Session 对话事实，包括：

- Profile / Bundle / Patch 解析和 provenance；
- Loader / Fiber activation、startup settlement 和 shutdown recovery；
- ignored frontend contribution；
- unsupported renderer hint 或 renderer props 校验失败；
- registration draining、lease timeout 和 forced shutdown 风险；
- Host capability 缺失、projection gap 和 observability sink failure；
- ephemeral Session、degraded codec 和 storage health。

Diagnostics：

- 不进入模型 Context；
- 不作为 Session resume 的替代事实；
- 不混入 CLI `--json` 的业务结果；
- Desktop 可在诊断页展示，CLI 写 stderr 或显式 diagnostics 命令；
- 必须在进入日志、IPC 或 crash report 前统一脱敏。

## 3. 数据流与所有权

```mermaid
flowchart LR
  J["Append-only Session Journal"] --> DP["Durable Projector"]
  DP --> SNAP["Session Projection snapshot<br/>throughJournalSeq"]

  TR["Agent / LLM / Tool Runtime"] --> LP["Live Progress stream<br/>runtimeInstanceId + liveSeq"]
  BOOT["Boot / Cordis / Host"] --> DG["Runtime Diagnostics"]

  SNAP --> HA["Host Adapter"]
  LP --> HA
  DG --> HA

  HA --> D["Desktop fixed renderer"]
  HA --> R["CLI run"]

  D --> AL["Built-in renderer allowlist"]
  AL -->|"known + valid"| SR["Specialized built-in renderer"]
  AL -->|"unknown / invalid"| GR["Generic fallback"]
  R --> GR
```

Plugin 只能贡献后端定义、执行结果和可选的 JSON-safe renderer hint。Host Adapter 负责传输和展示适配，不重新判断 Tool policy、不修补 Session、不改变 terminal state。

## 4. Generic Tool DTO

### 4.1 顶层合同

所有工具都必须能投影为 `ToolProjectionV1`。字段名称和状态值是稳定 Host ABI。

```ts
type ToolProjectionStateV1 =
  | "running"
  | "completed"
  | "failed"
  | "denied"
  | "aborted";

type ToolRunningPhaseV1 =
  | "validating"
  | "policy"
  | "awaiting-approval"
  | "queued"
  | "executing"
  | "finalizing"
  | "committing";

interface ToolProjectionV1 {
  kind: "tool";
  schemaVersion: 1;

  sessionId: string;
  agentRunId: string;
  turnId: string;
  stepId: string;
  pluginId: string;
  name: string;
  callId: string;

  state: ToolProjectionStateV1;
  phase: ToolRunningPhaseV1 | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;

  argsSummary: ToolArgsSummaryV1;
  modelOutput: readonly ToolModelOutputBlockV1[] | null;
  summary: string;
  detail: readonly ToolDetailBlockV1[];
  artifacts: readonly ToolArtifactProjectionV1[];
  failure: ToolFailureProjectionV1 | null;

  renderer: ToolRendererHintV1 | null;
}
```

Normative rules：

- `schemaVersion` 固定描述 generic DTO schema，不复用插件版本或 definition version；
- `pluginId + name + callId` 在所有更新中保持不变；`agentRunId` 标识当前 Agent run，不是 Runtime process id；
- `running` 时 `phase` 必须非空，terminal state 时必须为 `null`；
- `running` 时 `finishedAt`、`durationMs` 和 `modelOutput` 为 `null`；
- terminal state 必须有 `finishedAt`、非负整数 `durationMs` 和非空 `modelOutput`；
- `summary` 在所有状态都存在，必须是短、已脱敏、可直接 generic 展示的文本；
- `detail` 和 `artifacts` 使用空数组而不是 `undefined`；
- `failed`、`denied`、`aborted` 必须有 `failure`；`completed` 的 `failure` 必须为 `null`；
- `renderer` 永远可删除；删除后 generic DTO 仍必须完整可用。

### 4.2 Duration

`startedAt` 是 Core 接纳 call lifecycle 的 wall-clock 时间。`durationMs` 使用 Runtime monotonic clock 从接纳到 terminal candidate ordered commit 计算，持久化后不再根据 `startedAt / finishedAt` 重算。

Running UI 可以用本地时间显示临时 elapsed，但不能把它写回 DTO。系统休眠、wall clock 回拨和跨进程恢复不得产生负 duration。

### 4.3 Args summary

```ts
interface ToolArgsSummaryV1 {
  text: string;
  fields: readonly {
    name: string;
    value: string;
    redacted: boolean;
  }[];
}
```

`argsSummary` 由 Core 根据已校验 args、definition schema 和 redaction 并集确定性生成。插件可以提供字段 label 和额外敏感路径，但不能直接提交未经验证的最终摘要。

规则：

- secret 值替换为固定占位文本，不保留长度、前后缀或 hash；
- workspace 路径优先变成 workspace-relative 展示，Host-only 绝对路径不进入 DTO；
- 长文本、命令和 pattern 使用固定上限截断并明确标记；
- fields 顺序按 definition 的参数顺序，再按 key 稳定排序；
- summary 不用于恢复 executor args，也不能作为审计原始输入。

### 4.4 Model output

```ts
type ToolModelOutputBlockV1 =
  | { type: "text"; text: string }
  | { type: "artifact-ref"; artifactId: string; mimeType: string; alt: string };
```

`modelOutput` 是该 call 最终进入 Session Surface、供下一次模型请求看到的 Tool result。它在 Core result normalization 和 secret redaction 后生成，因此 Durable Projection 与模型历史引用同一个值，不维护第二份“UI 版结果”。

大文件、图片和二进制不以内联 base64 进入 DTO；使用 `artifact-ref`。Host 是否允许模型读取 artifact 由 Context / attachment policy 决定，renderer 打开 artifact 则由 Host artifact API 单独授权。

Denied、aborted 和 failed call 仍必须产生稳定、简短的 model output，避免下一次模型请求出现 dangling tool call。

### 4.5 Summary 与 detail

```ts
type ToolDetailBlockV1 =
  | { type: "text"; text: string }
  | { type: "code"; language: string | null; text: string }
  | { type: "key-value"; items: readonly { label: string; value: string }[] }
  | { type: "list"; items: readonly string[] };
```

Generic renderer 必须原生支持全部 detail block。这里故意不允许任意 HTML、Markdown execution、style、callback、command 或嵌套 component tree。

`summary/detail` 是展示数据，不得影响 Agent Loop 的 model output 或工具成功判定。Detail 校验失败时丢弃非法 block、记录 diagnostic，并继续使用 summary/model output 的 generic fallback；不能因此重写已经提交的 Tool terminal state。

### 4.6 Artifacts

```ts
interface ToolArtifactProjectionV1 {
  artifactId: string;
  kind: "file" | "image" | "diff" | "json" | "archive" | "other";
  label: string;
  mimeType: string;
  sizeBytes: number | null;
  digest: string | null;
}
```

Artifact 由 Session-owned artifact store 管理。DTO 只暴露 opaque `artifactId` 和安全 metadata：

- 不暴露绝对路径、`file://` URL、可执行 command 或任意下载 URL；
- Desktop 通过 preload/main 的受控 artifact API 打开；
- CLI 通过显式 export/open 命令处理；
- artifact 缺失不改变历史 tool state，展示为 unavailable 并产生 diagnostic；
- digest 用于完整性，不作为 secret 的可逆替代；敏感 artifact 可以省略 digest。

### 4.7 Failure

```ts
interface ToolFailureProjectionV1 {
  code: string;
  message: string;
  retryable: boolean;
  outcomeUnknown: boolean;
}
```

`message` 是已脱敏的用户可见说明。原始 Error、stack、cause 和 stderr 不进入 generic DTO；它们只能进入受控、脱敏 diagnostics。

`outcomeUnknown: true` 时 `state` 必须是 `failed`，不能标成 `aborted`。UI 必须明确避免自动重试提示；用户显式重做会创建新 `callId`。

## 5. Tool 状态机

```mermaid
stateDiagram-v2
  [*] --> running
  running --> completed: ordered commit succeeds
  running --> failed: validation/body failure committed as terminal
  running --> denied: policy/approval/capability deny
  running --> aborted: confirmed cancellation without unknown side effect
  completed --> [*]
  failed --> [*]
  denied --> [*]
  aborted --> [*]
```

状态只能单调前进：

- terminal state 不得回到 `running`；
- terminal state 之间不得互相改写；
- live body settle 仍保持 `running/finalizing` 或 `running/committing`，直到 ordered Journal commit 成功；
- specialized renderer 不得拥有独立状态机；
- 迟到 progress、重复 terminal 和低于当前 Journal seq 的更新被忽略并产生有界 diagnostic。

post hook/finalizer 异常记录在 `finalizerFailures`，不改写 executor 的成败；checkpoint 或终态提交失败阻断执行，不能伪造 durable terminal。Invalid arguments 可以从第一个可观察 snapshot 直接显示为 `failed`；实现不必为了动画先发一个 `running` frame。语义上它仍经过同一个 call lifecycle 和有序 terminal slot。

## 6. Live Progress 合同

```ts
interface ToolLiveProgressV1 {
  kind: "tool-progress";
  schemaVersion: 1;
  runtimeInstanceId: string;
  liveSeq: number;
  throughJournalSeq: number;
  sessionId: string;
  pluginId: string;
  name: string;
  callId: string;
  phase: ToolRunningPhaseV1;
  message: string | null;
  current: number | null;
  total: number | null;
}
```

规则：

- `current/total` 只有在二者均为有限非负数且 `current <= total` 时出现；
- message 经过固定长度上限和 redaction；
- executor 只能更新自己的 `callId`；
- Core 对频率和总字节数限流，丢弃中间 progress 不影响执行；
- approval 状态由 Core / Host Broker 投影，插件不能伪造 `awaiting-approval`；
- final terminal 通过 Durable Projection 或带 Journal cursor 的 committed upsert 发布，不由 progress event 宣布；
- runtime restart 后 `liveSeq` 从新 instance 重新开始，Host 必须按 `runtimeInstanceId` 区分。

### 6.1 无丢失握手

Host 打开 Session 投影流时，Runtime 必须在逻辑上原子完成：

1. 捕获一个 live cursor；
2. 返回 `throughJournalSeq` 明确的 Durable snapshot；
3. 回放 cursor 之后仍在 buffer 中的 live events；
4. 继续实时订阅。

实现可以使用锁、单线程队列或 sequence barrier，但不得采用“先异步读 snapshot，再随便订阅”的竞态路径。无法覆盖 gap 时返回 `resync-required`，Host 重新执行完整握手。

## 7. Runtime Diagnostic DTO

```ts
type RuntimeDiagnosticSeverityV1 = "info" | "warning" | "error" | "fatal";

interface RuntimeDiagnosticV1 {
  kind: "runtime-diagnostic";
  schemaVersion: 1;
  runtimeInstanceId: string;
  diagnosticId: string;
  occurredAt: string;
  severity: RuntimeDiagnosticSeverityV1;
  code: string;
  source: "boot" | "composition" | "cordis" | "session" | "llm" | "tool" | "host" | "projection";
  message: string;
  pluginId: string | null;
  name: string | null;
  callId: string | null;
  details: Readonly<Record<string, JsonValue>>;
}
```

Diagnostics code 必须稳定，message 可以本地化。`details` 经过 key allowlist、深度/大小上限和 secret scanner；原始插件 config、credential、环境变量、完整 stack 和任意 Error object 不得跨 Host 边界。

同一重复问题应按 code + source + identity 做有界聚合，避免 renderer 或 stderr 被高频警告淹没。

## 8. Allowlisted renderer

### 8.1 Renderer hint 只是数据

```ts
interface ToolRendererHintV1 {
  id: string;
  schemaVersion: number;
  props: JsonValue;
}
```

插件可以在 terminal candidate 中提供 renderer hint。Projection Service 只有在以下条件全部满足时才把它放入 Host DTO：

1. `id` 存在于当前产品构建的 renderer allowlist；
2. 该 id 支持声明的 `schemaVersion`；
3. props 通过该 renderer 的构建时 JSON Schema；
4. props 通过平台 redaction、深度、key、数组长度和总字节上限；
5. 当前 Host 声明支持该 renderer capability。

失败时：

- `renderer` 设为 `null`；
- generic DTO 其他字段保持不变；
- 记录 `UNSUPPORTED_TOOL_RENDERER` 或 `INVALID_TOOL_RENDERER_PROPS` diagnostic；
- 工具插件、Session resume 和 Agent Loop 不因此失败。

### 8.2 构建时 allowlist

Allowlist 由 ActSpace 产品代码拥有，逻辑形态为：

```ts
interface BuiltInToolRendererRegistration {
  id: string;
  supportedSchemaVersions: readonly number[];
  validate(props: JsonValue, schemaVersion: number): boolean;
  component: BuiltInReactComponent;
}
```

`component` 永不来自插件包、Session、Profile、Bundle、Patch、网络或用户目录。插件不能通过 props 传函数、事件 handler、HTML、CSS、模块地址、命令或协议 handler。

### 8.3 Generic fallback 是主合同

Generic fallback 至少展示：

- tool label / `name` 和当前 state；
- redacted args summary；
- running phase 或 terminal duration；
- summary 和 detail blocks；
- model output；
- artifact 列表；
- failure message 和 `outcomeUnknown` 警示。

Specialized renderer 可以改善布局、diff、图片、Todo 或 Browser 展示，但必须保留相同 state、failure 和 artifact 语义。它不能隐藏 denied / failed / aborted，也不能触发未经 Host API 审批的副作用。

### 8.4 Tool renderer 不存在 required 模式

Tool renderer hint 永远是 optional enhancement，不能声明 required。一个后端工具若离开专用 renderer 就无法正确使用，说明其 generic result contract 不完整，不得进入 v2 Tool ABI。

插件 manifest 仍可按上位插件 Runtime ABI 声明 `frontend.required=true`；固定前端 Host 会把该插件判为不兼容，并按 Entry required / optional 规则拒绝 Boot 或跳过整项行为激活。这个声明不会让 Host 装载插件前端代码，也不能把某个 renderer hint 提升成 required。

任何 renderer module、script、style 或 HTML contribution 都不属于 Tool Projection ABI。

## 9. Host 映射

### 9.1 Desktop

- 本机独立服务持有 BootedRuntimeProfile 和投影。Electron main 不装配 Runtime，只经 Host 协议订阅（`sessions.observe`）再转给 renderer；
- preload 暴露 typed、窄化、可取消的 snapshot / stream IPC；
- renderer 不接触 Cordis Context、Session 文件、artifact 路径或 executor；
- renderer reload 执行 snapshot + cursor 握手，不依赖旧 React state 恢复；
- allowlisted component crash 时 Error Boundary 回退 generic renderer，并上报 diagnostic。

### 9.2 CLI run

- 默认 stdout 仍只输出最终 Agent 文本；
- `--json` 输出 invocation final result，可以包含最终 durable tool projections，但不混入 diagnostics；
- `--jsonl` 使用有 `kind + schemaVersion` 的 envelope 输出 live projection 与最终结果；
- diagnostics 写 stderr；
- 非 TTY 环境不输出 spinner、颜色控制字符或未结构化 progress。

### 9.3 Host 一致性

Desktop 与 CLI run 可以有不同排版，但不能改变 DTO 状态、failure code、model output、Journal cursor 或是否允许执行。当前不另设交互式 CLI 业务入口。

## 10. 失败、取消、卸载与恢复

### 10.1 Projection failure

| 失败 | 行为 |
|---|---|
| specialized renderer 未知或 props 非法 | generic fallback + diagnostic；Session 与工具结果保持有效。 |
| live progress 丢失或乱序 | 丢弃推测状态，重新 snapshot；不修改 Journal。 |
| generic projector 遇到 unknown ignorable event | 保留 raw event、标记 degraded、跳过该 event 的扩展 projection。 |
| generic projector 遇到 unknown required event | 允许 raw browse/export，阻止 resume / 新写入。 |
| known core event 无法形成合法 generic DTO | 标记 corruption / Core invariant failure，阻止继续执行。 |
| artifact 缺失 | DTO 保持原 artifact ref，Host 显示 unavailable，记录 diagnostic。 |

### 10.2 取消

- body 前确认取消：terminal `aborted`；
- body 中 executor 确认安全停止：terminal `aborted`；
- body 是否产生外部结果无法确认：terminal `failed` 且 `outcomeUnknown=true`；
- terminal commit 后的取消不改变 projection；
- approval deny 使用 `denied`，不是 `aborted`；
- Runtime shutdown 导致的 cooperative cancel 使用同一规则，不引入 Host 特例。

### 10.3 插件卸载与 Runtime restart

- registration draining 不删除已提交的 durable projection；
- in-flight call 继续显示原 `pluginId/name/callId`，并由 captured lease 使用旧 executor；
- 新 Runtime instance 的 registration 不接管旧 call，也不能发送旧 call 的 progress；旧 call 必须先由原 Runtime settle，或在 cold recovery 中追加保守终态；
- 卸载后历史 Session 仍可 generic browse，因为 DTO 和 Journal codec 不依赖 React plugin；
- 若 required Event Codec 缺失，按 Session codec 规则阻止 resume，但 generic raw browse 仍可用；
- lease timeout 是 Runtime diagnostic，不把工具伪装成 `aborted`。只有执行结果可确认时才提交 terminal state。

### 10.4 Cold recovery

Runtime 重启后不恢复旧 live progress。Session repair 根据 Journal：

- call 尚未越过 dispatch boundary：追加 `aborted/not-started` 终态；
- 已越过 dispatch boundary 但无 terminal result：追加 `failed/OUTCOME_UNKNOWN`；
- 已有 terminal event：保持原状态，不重复提交；
- repair 后重新生成 Durable Projection，再允许 Host resume。

## 11. Redaction 合同

三个平面都执行 fail-closed redaction，但来源不同：

| 平面 | 允许内容 | 禁止内容 |
|---|---|---|
| Durable Session Projection | Core-redacted model output、args summary、safe detail、artifact ref | credential、Host handle、绝对 secret path、原始 Error object |
| Live Progress | 简短 phase/message/counter | raw args、stdout dump、环境变量、任意插件 JSON |
| Runtime Diagnostics | allowlisted structured details、稳定 code | secret config、完整 credential ref resolution、未经清洗 stack/cause |

强制规则：

- renderer props 再次经过与 generic DTO 相同或更严格的 redaction；
- specialized renderer 不能请求 raw args 或 raw executor result；
- diagnostic message 不得通过字符串拼接带入插件 config 或 Error dump；
- artifact 内容不随 DTO 自动读取，必须经过 Host artifact authorization；
- redaction 失败时丢弃可选 detail/progress/renderer props；若失败字段属于 model output 或核心 terminal identity，则 terminal commit fail-closed。

## 12. 示例

### 12.1 Generic completed tool

```json
{
  "kind": "tool",
  "schemaVersion": 1,
  "sessionId": "ses_01",
  "agentRunId": "run_01",
  "turnId": "turn_01",
  "stepId": "step_02",
  "pluginId": "actspace.filesystem-write",
  "name": "read_file",
  "callId": "call_07",
  "state": "completed",
  "phase": null,
  "startedAt": "2026-08-22T10:00:00.000Z",
  "finishedAt": "2026-08-22T10:00:00.014Z",
  "durationMs": 14,
  "argsSummary": {
    "text": "Read packages/core/runtime/src/index.ts",
    "fields": [
      { "name": "path", "value": "packages/core/runtime/src/index.ts", "redacted": false }
    ]
  },
  "modelOutput": [
    { "type": "text", "text": "1: export * from './runtime';" }
  ],
  "summary": "Read 1 line",
  "detail": [
    { "type": "key-value", "items": [{ "label": "Encoding", "value": "utf-8" }] }
  ],
  "artifacts": [],
  "failure": null,
  "renderer": null
}
```

### 12.2 Allowlisted renderer hint with generic fallback

```json
{
  "kind": "tool",
  "schemaVersion": 1,
  "sessionId": "ses_01",
  "agentRunId": "run_01",
  "turnId": "turn_02",
  "stepId": "step_03",
  "pluginId": "actspace.filesystem-write",
  "name": "write_file",
  "callId": "call_11",
  "state": "completed",
  "phase": null,
  "startedAt": "2026-08-22T10:01:00.000Z",
  "finishedAt": "2026-08-22T10:01:00.042Z",
  "durationMs": 42,
  "argsSummary": {
    "text": "Update src/config.ts",
    "fields": [{ "name": "path", "value": "src/config.ts", "redacted": false }]
  },
  "modelOutput": [{ "type": "text", "text": "Updated src/config.ts" }],
  "summary": "Updated 3 lines",
  "detail": [{ "type": "text", "text": "The file was written atomically." }],
  "artifacts": [
    {
      "artifactId": "artifact_diff_11",
      "kind": "diff",
      "label": "src/config.ts diff",
      "mimeType": "text/x-diff",
      "sizeBytes": 412,
      "digest": "sha256:example"
    }
  ],
  "failure": null,
  "renderer": {
    "id": "actspace.diff",
    "schemaVersion": 1,
    "props": { "artifactId": "artifact_diff_11" }
  }
}
```

如果当前 Host 不支持 `actspace.diff`、schemaVersion 不匹配或 props 非法，只删除 `renderer` 并展示其余 generic 字段。工具结果本身不变化。

### 12.3 Outcome unknown

```json
{
  "kind": "tool",
  "schemaVersion": 1,
  "sessionId": "ses_01",
  "agentRunId": "run_01",
  "turnId": "turn_03",
  "stepId": "step_01",
  "pluginId": "actspace.filesystem-write",
  "name": "bash",
  "callId": "call_19",
  "state": "failed",
  "phase": null,
  "startedAt": "2026-08-22T10:02:00.000Z",
  "finishedAt": "2026-08-22T10:02:05.000Z",
  "durationMs": 5000,
  "argsSummary": {
    "text": "Run command [redacted]",
    "fields": [{ "name": "command", "value": "[redacted]", "redacted": true }]
  },
  "modelOutput": [
    { "type": "text", "text": "The command outcome could not be confirmed after runtime interruption." }
  ],
  "summary": "Command outcome is unknown",
  "detail": [],
  "artifacts": [],
  "failure": {
    "code": "OUTCOME_UNKNOWN",
    "message": "The runtime stopped after the side-effect boundary.",
    "retryable": false,
    "outcomeUnknown": true
  },
  "renderer": null
}
```

## 13. 必须通过的合同测试

### 13.1 Durable Projection

- 同一 Journal prefix 重建得到 byte-stable generic DTO；
- 删除 projection cache 后可完整重建；
- terminal state 在 ordered Journal commit 前不可见；
- unknown required / ignorable event 分别执行正确降级；
- cold repair 不修改既有 event，只追加保守终态。
- 后台通知 Inbox projection 按 enqueue seq 稳定重建，claimed / discarded message 不再显示为 pending。

### 13.2 Live Progress

- snapshot + cursor 握手不丢失 snapshot 期间发生的更新；
- live gap、overflow 和 runtime instance 切换触发 resync；
- 高频 progress 可合并且不改变 terminal result；
- terminal 后迟到 progress 被忽略；
- plugin 不能为其他 `callId` 发送 progress。

### 13.3 Generic DTO 与状态机

- 五种 state、phase/nullability、duration 和 failure 组合通过 schema 验证；
- body 先完成但未轮到 ordered commit 时仍显示 running/finalizing；
- denied、aborted、failed 都生成非 dangling model output；
- `OUTCOME_UNKNOWN` 永远是 failed 且不提供自动重试；
- Desktop 与 CLI run 对相同 Journal facts 输出相同语义字段。

### 13.4 Renderer allowlist

- known id + supported schema + valid props 使用内置 renderer；
- unknown id、版本不支持、props 超限或非法全部回退 generic；
- specialized component throw 时 Error Boundary 回退 generic；
- Profile、Session 或插件目录不能引入 executable renderer code；
- `frontend.required=true` 按上位插件 ABI 使固定 Host 判定插件不兼容；script/style/module contribution 永不执行。

### 13.5 Redaction 与 artifact

- credential 和敏感 args 不出现在三个平面；
- renderer props 不能恢复 generic DTO 已删除的 secret；
- artifact DTO 不包含绝对路径或 `file://` URL；
- artifact 读取必须经过 Host authorization；
- 原始 Error stack / cause 不跨 IPC 或 stdout JSON。

### 13.6 卸载与恢复

- draining registration 的历史 DTO 不消失；
- 新 Runtime instance 无法更新旧 `callId`，只能在 Session repair 后开始新 call；
- lease timeout 只产生 diagnostic，不伪造 terminal state；
- restart 后不重放旧 live progress；
- dispatch boundary 后缺 terminal 的 repair 投影为 failed / outcome unknown。

## 14. 实施时仍需确定的机械细节

以下项目可以在 execution plan 中确定，不改变本文合同：

- Projection Core、shared DTO 和 Host transport 的最终 package / 文件位置；
- Desktop IPC channel、CLI JSONL envelope 的具体名称；
- live buffer、progress rate、summary/detail/props 大小和深度上限；
- `runtimeInstanceId`、`liveSeq` 和 snapshot cursor 的具体编码；
- projection cache 的物理格式和失效实现；
- 首批 built-in renderer allowlist 条目和 React component 文件名；
- artifact API 的 IPC 方法名、缩略图策略和缓存参数；
- diagnostics 聚合窗口、日志采样和 metrics 名称。

这些机械选择不得引入插件前端代码、第二份 renderer-only tool state、未脱敏 live payload 或绕过 Journal 的 terminal 更新路径。

## 15. 当前读取实现与独立水位

### 水位

Journal 是唯一事实源。Projection、Global Index、Window Index 和 Client store 都必须可删除、可重建，不能参与 Agent resume 或 canonical export。

每个读模型显式携带自己的水位，Runtime observation 已通过 Desktop IPC 暴露：

```text
acceptedThroughSeq   当前进程已接受的 Journal prefix
durableThroughSeq    Persistence barrier 已确认的 prefix
projectionThroughSeq Session Projection 覆盖的 prefix
  windowThroughSeq     当前 Window observation 的尾部
indexGeneration      Global Index 自身的发布代次
```

accepted 与 durable 不合并。对外宣称“已持久化”的 API 必须经过 flush barrier。

### Global Aggregate

会话的 `updatedAt` 从 `createdAt` 起算，按日志顺序取最后一个非 `session/end-seed` 事件的时间。收尾记录仍推进 `throughJournalSeq`。Runtime、客户端增量、列表索引与转录的最后活动时间遵循同一规则，正常退出不会把旧会话移到顶部或标成未读。列表投影 v2 在首次读取旧索引时按会话分批重建，保留使用统计游标。

Global Index 保存每个 Session 的摘要贡献，并用新水位替换旧贡献。它不保存完整消息，也不作为 Agent resume 输入。Usage Index 保存按 Session 水位校验的 `UsageActivityRow[]`，统计页从这些行聚合，缺失时才回到 Journal replay。

```ts
type GlobalSessionSummary = {
  sessionId: string
  throughJournalSeq: number
  summaryVersion: number
  createdAt: string
  updatedAt: string
  workspaceRoot: string | null
  profileId: string
  title: string | null
  pinned: boolean
  archived: boolean
  completedTurnCount: number
  usage: RuntimeUsageSummary
  accessState: SessionAccessState
}
```

Usage 页面还需要按日、模型、请求状态的活动 bucket；不能只保存 total token/cost。未知费用、币种和失败请求必须保留。

规则：

- 每条摘要独立保存 `throughJournalSeq`；
- 同一 Session 只接受更高水位或更高 `summaryVersion`；
- 缺失、损坏、版本不匹配时只重建该 Session；
- Index 写入失败不阻止 Journal append 或 recovery；
- 删除 Index 后从 Session Projection 重建；
- 当前 Global Index 首次构建会遍历所选 Provider 的 Session，并读取一致快照生成摘要；后续查询复用内存索引。不能据此承诺冷启动无需读取全部 Journal。

### Session Projection Registry

Host Registry 是完整 Session Projection 的唯一生产驱动器。领域只注册纯 definition，不自行维护第二份完整状态。

当前 keys：

| Key | 来源 | 用途 |
| --- | --- | --- |
| `metadata` | title、pinned、archived | Global、Client |
| `todos` | `plugin/actspace.todo/todo-write` | Client |
| `sessionStats` | turn、step、compaction | Client |
| `providerUsage` | request/assistant/step usage | Global、Client |
| `pendingInbox` | Inbox enqueue/claim/discard | Client |
| `delegations` | delegation lifecycle | Client |
| `surface`、`tools` | Journal Surface、tool lifecycle | Window support |
| `contextEstimate` | request/system-prompt、request/tools、request header/context、补充上下文、surface append / replace（[请求记录规范](agent-spec-request-record.md) §6.3） | Client |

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

2026-10-18：`providerUsage` 的 `stateVersion=2`，累计 Token 和费用增量维护；Step 结束释放请求关联与用量纠正缓存。已知零费用与未知费用分别处理；旧 checkpoint 版本不匹配时重建。

### Window Presentation

Host 提供有界 raw event window，Client 为 Chat、Trajectory、Tool Card 分别建立展示投影：

```ts
type SessionEventWindow = {
  sessionId: string
  fromSeq: number
  throughSeq: number
  journalThroughSeq: number
  beforeSeq: number | null
  events: readonly SessionEventEnvelopeV1[]
  deferredDetails: readonly DeferredDetailRef[]
  support: readonly WindowSupportFact[]
}
```

Window 规则：

- 默认按完整 Turn 分页（每页 20 个 Turn），同时受事件数（默认 2000，调用方可降低）和 JSON 字节数（默认约 2 MB）限制；
- 历史页（非 `afterSeq`、非 `includeToolDetails`）先剔除展示用不到的负载再计上限：已有 `assistant/message` 定稿的消息不再携带其 `assistant/chunk` 流式增量（只有旧会话还有 chunk，新会话不再写入，见[流式输出规范](agent-spec-live-assistant-stream.md)）；`request/context` 已足够小，原样保留；窗口不从头开始时，把窗口起点之前最近一条 `request/system-prompt` 和 `request/tools` 放到窗口最前面（不占事件与字节预算），轨迹的「系统」行和工具 Schema 因此始终有内容（[请求记录规范](agent-spec-request-record.md) §7）。2026-09-26 本机 59 个会话统计：chunk 占 journal 事件约 97%，request/context 占字节约 22%，精简前 55/59 个会话首页装不下一轮完整 Turn；
- 超大 Turn 可以在 Turn 内续页；
- Surface replacement、跨页工具关联和请求关系进入 support；
- 大型 args/result/detail/artifact 返回 `DeferredDetailRef`，详情必须按 `sessionId + callId/artifactId` 读取并重新执行 redaction；
- prepend、append、replace 按 seq 和 message/call identity 去重；
- 加载历史页不能修改 Session Projection 的 title、todo、usage 或 activity。

Chat 读取 Surface 和 Host facts；Trajectory 保留 raw events、source、surface 和绝对 seq；Tool Card 读取结构化 args/result/detail，不解析模型文字推断后台任务。

### Observation 与缓存

Host 已提供一次性 observation，避免 Desktop 先读 snapshot、再读 events、最后自行猜测一致性：

```ts
type SessionObservation = {
  sessionId: string
  acceptedThroughSeq: number
  durableThroughSeq: number | null
  projection: SessionProjectionSnapshot
  window?: SessionEventWindow
}
```

`RuntimeDesktopSessionProjection` 由同一次 observation 生成，供固定 UI 使用；renderer 不得再自行组合完整 snapshot 与独立事件读取。

Projection 和 window 必须来自同一读取切面。并发 append 时整体重试或明确进入下一次 observation。

Session Projection Cache 保存 reducer state、stateVersion、checkpoint seq、pending transaction 和逻辑事件索引；Global Session Index 是从所选 Provider 重建的内存摘要，Journal 没变的 Session 重建时直接用跨运行保留的摘要；Usage 保持自己的派生缓存。当前冷读与缓存预算见[存储规范](agent-spec-session-core-persistence-separation.md#5-冷读与缓存)，不再读取旧磁盘 checkpoint。

### Registry 原子提交与恢复

`packages/session/session-projection/src/registry.ts` 是唯一 Host registry。所有 definition 成功后才提交新状态与水位；checkpoint 保存内部 reducer state 而非展示 value。`replayTail` 先验证尾部连续性，再折叠有效事务与 pending，不生成中间 view 或实时通知；实时事件走 apply。未知 required 事件不伪装成可写会话。

2026-10-18：Runtime 完成 definition 注册后调用 `seal()`，不再保留第二份完整重放正文，保留最近 512 条事件指纹和 pending transaction。已知重复幂等；冲突或超过保留范围、无法证明一致的旧重复要求 resync。未封口 registry 为兼容晚注册仍可保留历史，不能把生产封口行为泛化为所有实例。`checkpoint` 是派生状态对象，不表示启用了新的 JSON 检查点文件。

2026-12-22：回放（`sync`、`replayTail`、晚注册时重建）不发布中间 view，所以按 definition 折叠整串事件：先取出已提交事务里、类型被接受的事件（每条事件只判断一次），再交给每个 definition；给了 `applyMany` 的整串一次拿到，没给的逐条 `apply`。实时事件仍然逐条走 `apply`。`surface` 和 `tools` 给了 `applyMany`：对话整串只从 view 复制一份，工具状态按 callId 建索引、整串只排一次序，回放一个会话的用时不随工具调用次数的平方增长（`packages/core/runtime/src/projection/read-model-replay.scale.test.ts`）。任何一个 definition 抛错时 cell 保持原样；几个 definition 都会抛错时报出来的是注册在前的那个，不是事件在前的那个。

Runtime 的 SessionReadModel 组合 Surface、tool lifecycle、workspaceRoot、updatedAt 和 contextEstimate；昂贵预览按语义输入复用，不能用累计 token 代替当前占用，也不虚构缺失模型容量。

`RuntimeSessionController.readProjection` 返回全会话水位、snapshot/values、window、activeMessageIds 和 deferredToolCalls。用户 Task 消息可以位于 turn/start 前；历史页尾不能覆盖最新 facts。大工具传输裁剪不修改 Journal 原文；完整导出不得只复制已加载页。

ClientSessionStore 按 sessionId 管理 facts/window/live overlay，请求 generation 防旧响应覆盖新状态；equal-seq same-value 幂等，equal-seq conflict 触发 resync。Desktop main 负责传输和 live adapter（权限在服务里判断），renderer 共用一个 Session store。Chat、Trajectory、Tool Card 各自展示，不创建独立历史文件。


### 轨迹的上下文来源与子会话工具（2026-10-18）

- 请求快照的 `contextSections` 保留 `id/owner/order/content/provenance`，`contextModelFacts` 保留模型事实的贡献者身份。它们与全文一起参与历史窗口首份/变化份保留，其余沿用 `promptUnchanged`。适配器改写后无法对应来源、或新增元数据超过预算时，字段为 null，界面回退全文，不解析文字猜来源。
- 固定系统提示词只比较固定 system 来源；规则、技能目录、已加载技能、运行信息按来源生成首次、更新、移除的上下文展示行。它们是请求组成投影，不是新增 Journal 事件，也不改变实际 LLM 消息角色。原文和实际完整 system 消息仍可查看，规则路径来自 provenance。
- 动态补充继续展示原有来源和生命周期；旧日志没有结构化来源时维持旧展示，不凭 XML 或 Markdown 标记反推来源。
- user/context 概述展示已有开始时间，复用本地时间/Unix 切换。
- 父轨迹通过 `subagent/spawned` 的 callId/agentId 读取直接子 Session（老会话是 `delegation/requested` 的 parentCallId/childSessionId）。DesktopSessionBridge 引用计数订阅相关会话，数据仍归 ClientSessionStore；退出释放订阅，不切换当前会话。加载失败可重试，有更早历史时显式提供加载入口。
- 各 Session 独立构建工具记录，关联后使用子 Session 命名空间防 callId 冲突。子工具 Schema 来自子请求，父请求统计不重复计入子请求。当前不递归加载孙会话；跨页记录随加载补齐，不能将未加载历史显示为完整结果。
