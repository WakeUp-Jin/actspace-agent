# ActSpace v2 Tool Runtime ABI

本文维护工具定义、注册、执行顺序、审批、持久化和终态契约。第 7 节说明当前执行链与提前返回路径，第 13 节列出验收要求。工具名称见[命名契约](agent-spec-tool-name-contract.md)，内核与外壳的责任分工见[工具边界](agent-spec-tool-runtime-boundary.md)。

上位插件身份、Host ceiling、Host 重启与 Harness 租约生命周期合同见 [插件 Runtime ABI](./agent-spec-plugin-runtime-abi.md)；固定 Host DTO 见 [Runtime Projection 规范](./agent-spec-runtime-projection.md)。

## 1. 决策

ActSpace v2 保留已经验证的具体工具 executor 和协议实现，替换 v1 的集中式 ToolManager、静态枚举、ToolResult 聚合对象和 Desktop UI 耦合。

新的 Tool Runtime 遵循五条总原则：

1. Tool definition 与 executor 分离；模型、Prompt 和固定前端只能看到数据合同，不持有执行函数。
2. `prepare()` 一次性捕获 exact registration、definition、permission contract、executor 和 activation lease。
3. 单次调用从参数校验到终态提交都不能切换到另一份同名工具实现。
4. Core admission、Host approval、单调安全检查、durability checkpoint 和 Journal invariant 不可由插件 hook 绕过。
5. body 可以按明确声明有界并行，终态 Journal 和 Surface 提交必须保持模型 tool-call 顺序。

本文中的“必须”“不得”是 ABI 约束，不是实现建议。

## 2. 范围与非目标

本文覆盖：

- 工具身份和版本；
- definition / executor 的公共边界；
- Registry 注册、启动发布、draining 和 activation lease；
- prepared execution 的一次性语义；
- 参数校验、策略、审批、checkpoint、body、post/finalizer 和提交顺序；
- 并行、取消、插件卸载、崩溃恢复和脱敏；
- 现有 executor 迁移时保留与删除的边界。

本文不定义：

- 插件市场、签名、下载或不可信代码沙箱；
- Desktop React component 或插件前端代码；
- 某个具体工具的参数和业务行为；
- Journal 的 raw JSONL 物理写入细节；
- 进程外 executor RPC。v2 Tool 插件仍是受信任的同进程后端代码。

## 3. 稳定身份

### 3.1 `pluginId`

`pluginId` 来自已验证的插件 manifest，是插件所有权和 provenance 身份。发布后不得把同一个 `pluginId` 转让给无关插件。

### 3.2 `name`

`name` 是 Runtime 和模型使用的全局稳定工具身份：

- 同一有效注册表中不得同时发布两个相同的 `name`。不同 Harness 可各自装配同名工具。
- 内置工具优先保留已经暴露给模型的稳定名称，例如 `read_file`、`write_file` 和 `bash`；
- 文案、实现优化和向后兼容的 schema 扩展可以保留 `name`；
- 工具用途、副作用类别或参数含义发生不兼容变化时必须使用新的 `name`；
- renderer 选择和 UI 文案不得成为 `name` 的组成部分。

`pluginId` 表示谁拥有工具，`name` 表示工具是什么。二者都进入 durable provenance 和固定投影，不能用易变的 registration id 替代。

### 3.3 `callId`

`callId` 在一个 Session 内唯一且永不复用。Provider 返回的 tool-call id 只有在非空、合法且当前 Session 未使用时才可直接采用；否则 Core 生成 opaque id，并把原始 Provider id 作为非权威诊断字段保留。

重试、用户确认后的再次执行和 `outcome-unknown` 后的人工重做都创建新 `callId`。任何终态结果只能引用一个既有 `callId`。

### 3.4 Definition 与 registration 版本

- `definitionVersion` 和 `resultSchemaVersion` 都要求显式提供正的安全整数。前者随分发记录写入会话。定义身份以 `definitionDigest` 为准。
- Core 对规范化 definition 计算 `definitionDigest`，用于 approval 绑定和 Journal provenance。
- `registrationId` 标识进程内一次注册。分发记录带该字段供追溯，不能据此跨进程恢复租约。

## 4. Definition 与 executor 分离

[工具定义和校验](../../../packages/core/tool-runtime/src/definition.ts)要求 `abiVersion` 为 2，`pluginId` 和 `description` 非空，名称匹配 `^[a-zA-Z0-9_-]+$` 且最长 128 个字符。`modes` 必填，元素限 `chat`、`plan`、`agent` 且不得重复。未声明的模式不可见。版本要求见第 3.4 节。下例说明数据与执行接口的分工，实际类型以源码为准。

```ts
interface ToolDefinitionV2 {
  abiVersion: 2;
  pluginId: string;
  name: string;
  definitionVersion: number;
  description: string;
  inputSchema: JsonSchema;
  effects: readonly ToolEffectV1[];
  modes: readonly ("chat" | "plan" | "agent")[];
  concurrency: "exclusive" | "read-only" | "declared-safe";
  sensitiveArgumentPaths: readonly JsonPointer[];
  resultSchemaVersion: number;
}

interface ToolEffectV1 {
  capabilityId: string;
  mode: "read" | "write" | "execute" | "use";
  resourceScope: string | null;
}

interface ToolExecutorV1<TArgs = unknown> {
  execute(args: TArgs, context: ToolExecutionContextV2): Promise<ToolBodyResultV1>;
}

interface ToolExecutionContextV2 {
  pluginId: string;
  name: string;
  callId: string;
  sessionId: string;
  agentRunId: string;
  turnId: string;
  stepId: string;
  signal: AbortSignal;
  capabilities: ToolCapabilitySet;
  reportProgress(update: ToolProgressUpdateV1): void;
  createArtifact(input: ToolArtifactInputV1): Promise<ToolArtifactRefV1>;
  defer(finalizer: ToolFinalizerV1): void;
}

interface ToolBodyResultV1 {
  status: "completed" | "failed";
  modelOutput: readonly ToolModelOutputInputBlockV1[];
  summary: string;
  detail?: readonly ToolDetailInputBlockV1[];
  artifacts?: readonly ToolArtifactRefV1[];
  failure?: {
    code: string;
    message: string;
    retryable: boolean;
  };
}

type ToolFinalizerV1 = () => Promise<void>;
```

`effects` 只能引用当前 Runtime contract 已知、且位于 BootManifest Host ceiling 内的 capability id；任意字符串不能创造新能力。`resourceScope` 是给 policy 和 scheduler 使用的声明性范围，不是路径、socket 或 credential handle。`ToolCapabilitySet` 是 Core 根据最终 admission 构造的 opaque handle 集，executor 不能自行实例化。

`ToolBodyResultV1` 是尚未提交的 body candidate：`completed` 不得带 failure，`failed` 必须带 failure。其 model output、detail 和 artifact ref 仍须经过 post/finalizer、Core schema、redaction 和 ordered commit；返回该对象不表示工具已经终结。输入 block 的允许类型必须可归一化为 Runtime Projection 规范中的稳定 `ToolModelOutputBlockV1` / `ToolDetailBlockV1`，不能携带函数或 renderer code。

Definition 必须是冻结、JSON-safe、可 hash 的纯数据。它可以进入 Prompt、config dump、diagnostics 和 Session provenance。Executor 是不可序列化的运行函数，只能由 Tool Runtime 在持有 registration lease 时调用。

Executor context 不提供以下能力：

- Host approval broker；
- Core Journal writer；
- Cordis root Context；
- 任意 credential store；
- renderer IPC 或 React component registry；
- 绕过 Host ceiling 的原始文件、网络、进程或浏览器入口。

Executor 只能获得 admission 后缩窄过的 capability handles。凭据由对应 Host capability 在调用时解析，不作为 tool arguments、definition 或 Session 字段传入。

## 5. 注册合同

扩展只用 Cordis 的 `tools/pre-execute`、`tools/execute`、`tools/post-execute`；不再有 registration.middleware、ToolMiddleware 或单独排序链。参数干预后再次校验，安全检查仍属于 Tool Runtime。

三个干预点的 payload 和结果类型声明在 `packages/core/tool-runtime/src/hooks.ts`，监听器用 `onHook` 注册，写法见 [Cordis 事件 ABI 的「干预点的类型契约」](agent-spec-cordis-event-abi-and-eventhub-retirement.md#干预点的类型契约)。

一个 Tool contribution 必须原子提交 definition、executor 和随 registration 固定的 permission contract。禁止先发布 definition、稍后再补 executor，也禁止 executor 在静态全局变量中自行注册。

Registry 必须满足：

- 注册由 Cordis activation Effect 拥有，并返回可等待 disposer；
- 重复 `name` 注册失败，不能用“最后一个覆盖前一个”解决冲突；
- 发布前验证 ABI 版本、definition schema、稳定身份、capability 声明和 policy 引用；
- 发布后定义和权限契约不可变。替换生成新注册，已捕获的调用保留原实现。Harness 原地更新时机见[组合规范](agent-spec-profile-bundle-patch-layering.md)第 10 节。
- unload / Runtime shutdown 先停止 registration 接受新 preparation，再等待旧 lease drain；
- Registry lookup 只能返回 active registration，不返回 importing、failed、pending 或 disposed Fiber 的贡献。

Tool Registry 不维护全局 Composition Generation。每个 registration 只拥有自己的 identity、状态、lease 计数和生命周期。

## 6. Prepared execution 与 lease

### 6.1 `prepare()` 的原子边界

Tool Runtime 收到一个已进入当前 Step 的 tool call 后，必须在第一次 `await` 前完成以下动作：

1. 检查 Runtime 与 Tool preparation admission gate；
2. 按 `name` 解析唯一 active registration；
3. 捕获冻结的 definition、definition digest、executor、permission contract 和 concurrency classification；
4. 为该 registration 获取 activation lease；
5. 为当前模型 tool-call 顺序预留 result commit slot；
6. 返回 one-shot `PreparedToolCall`。

```ts
interface PreparedToolCall {
  readonly pluginId: string;
  readonly name: string;
  readonly callId: string;
  readonly registrationId: string;
  readonly definitionVersion: number;
  readonly definitionDigest: string;
  execute(): Promise<ToolTerminalResultV1>;
  cancel(reason: ToolCancelReasonV1): void;
  dispose(): Promise<void>;
}
```

`execute()` 最多调用一次。未调用、调用前失败、审批拒绝、checkpoint 失败、body 结束和终态提交失败都必须通过同一个 `try/finally` 路径释放 lease 和 commit slot。

### 6.2 Lease 保证

Lease 保证本次调用在以下整个区间使用同一 registration：

```text
prepare
  -> arguments validation
  -> pre-policy
  -> Host approval
  -> monotonic guards
  -> durability checkpoint
  -> body
  -> post/finalizers
  -> ordered Journal commit
  -> lease release
```

插件进入 draining 后不得接受新 `prepare()`，但已经持有 lease 的调用继续使用旧 executor 与该 Harness 的 Cordis 插入点。审批等待期间也持有 lease，因此不会发生“旧定义请求审批、新 executor 执行”的切换。

## 7. 执行顺序与提前返回

以下顺序对应 [PreparedExecution](../../../packages/core/tool-runtime/src/prepared-execution.ts) 和 [Loop 的工具适配](../../../packages/core/agent-loop/src/loop.ts)。先完成[整批可见性检查](agent-spec-tool-name-contract.md)，再按调用处理。Cordis 干预点仅在提供对应上下文时分发。

| 阶段 | 正常路径 | 提前返回与限制 |
|---|---|---|
| 1. 准备 | 捕获注册、租约与顺序槽，检查作用域，物化并校验参数 | 越权、受限或参数非法时进入终态，不运行 pre |
| 2. pre | `tools/pre-execute` 可返回经过改写的参数，改写后重新物化并校验 | 受保护输入禁止替换。失败时不进入执行 |
| 3. 权限 | 检查能力与租约，提取资源，评估权限，按需取得审批并复核 | 拒绝或中止后不进入工具体 |
| 4. 分发屏障 | 记录分发，等待 `before-tool-body`，再检查范围、授权和模式 | 检查点失败返回 `failed`，错误码 `CHECKPOINT_FAILED`，不调用工具体 |
| 5. 工具体 | `tools/execute` 选择执行入口，默认调用已捕获的执行器，校验基本返回结构 | 抛错或结构非法形成失败结果，继续收尾 |
| 6. 收尾 | `tools/post-execute` 修饰展示，按后进先出清理，再归一化、脱敏并限制输出 | 准备阶段已有终态时直接使用该结果，跳过工具体和 post |
| 7. 提交 | 按槽位顺序追加 `tool/result`，由数据派生 Surface，发出通知并释放租约 | 提交失败不能伪造成功或进入下一步 |

下文的权限约束和验收要求用于判断插件能否接入。不得借钩子绕过必要检查。

### 7.1 Arguments validation

- 使用 captured definition 的 `inputSchema` 校验原始 arguments；
- 在本阶段完成默认值、规范化和不可变 materialization；
- 参数只允许通过前置干预点返回新值并重新校验。进入权限评估后不得改写。
- 校验失败产生 `failed / INVALID_ARGUMENTS` terminal candidate，不进入 policy、approval、checkpoint 或 body；
- schema validator 不得解析 credential、访问网络或执行工具副作用。

### 7.2 Extensible pre-policy

前置干预点和权限策略分开处理。`tools/pre-execute` 作用于参数，策略再按实际参数提取资源、评估权限。拒绝优先于需要确认，需要确认优先于继续。Hook 不能放宽 Core、Host 或更早策略的拒绝，也不能自行构造审批令牌。

Policy hook 不得：

- 调用 executor body；
- append 核心 Tool Journal event；
- 修改 args 或 definition；
- 获取 secret；
- 把调用标记为已完成；
- 注册一个“跳过后续策略”的 finalizer。

### 7.3 Host approval

复用授权或自动复核可能直接给出决定。仍需人工确认时，由 Host Adapter 的 Approval Broker 接入客户端。

- Desktop 映射到 IPC 审批 UI；
- 当前 CLI run 不提供交互式审批页面，按 headless 审批结果结束或拒绝执行；
- CLI run 由显式 permission mode 决定，不能交互时返回稳定拒绝或 `APPROVAL_REQUIRED`；
- 必须人工审批而没有 Broker 时拒绝执行。

Approval 必须绑定 `callId + pluginId + name + definitionDigest + normalizedArgsDigest + requested capability scope`。过期、取消、Host 切换、definition 不匹配或 scope 不足的 approval 不可复用。

Approval 是“在当前事实下允许继续”，不是永久授权。它不能覆盖下一阶段发现的 capability 缩减、Session 结束或取消。

### 7.4 Core monotonic guards

审批后、checkpoint 前，Core 重新检查：

- prepared call 尚未终结且未重复 dispatch；
- caller signal 尚未取消；
- Session、Run、Turn 和 Step 仍允许该 call 继续；
- captured registration lease 仍有效；
- Host capability ceiling 没有收窄到不再允许本次 effects；
- approval 与 definition / args digest 仍匹配；
- concurrency slot 和 workspace / resource guard 已获得；
- Core invariant validator 没有发现 dangling、重复或越序 call。

这些 guard 只能保持或减少 admission，不能新增插件未声明、Host 未提供或用户未批准的能力。已经持有 lease 的 registration 进入 draining 本身不使调用切换或失败；只有显式协作取消、Host ceiling 收窄或 Runtime shutdown policy 才能阻止其继续。

### 7.5 Durability checkpoint

当前 [Loop](../../../packages/core/agent-loop/src/loop.ts) 把 `recordDispatch` 写成 `tool-workflow/run-start`。它包含 `callId`、`pluginId`、`name`、`registrationId`、`definitionVersion` 和 `definitionDigest`。参数见 `tool/call`，审批见相应权限记录。效果列表、参数摘要和完整审批依据没有作为字段写进该分发事件。

`checkpointBeforeBody()` 失败时工具体调用次数为零，终态候选为 `failed`，错误码 `CHECKPOINT_FAILED`。成功后仍需复核权限范围、已用授权和模式。已持久化的分发记录表示副作用可能已发生，无法证明执行器已经被调用或执行成功。冷恢复若只有分发记录而无结果，保守记为 `outcome-unknown`，不得自动重试。

Ephemeral Profile 仍执行同一逻辑 append 和 invariant 检查，只是 durability barrier 明确为内存边界；Runtime diagnostics 必须显示该 Session 不具备 crash durability。

### 7.6 Executor body

`tools/execute` 可以返回替代的执行入口，未替换时调用捕获的执行器。一次调用只运行一次所选入口。执行器须遵守以下约束。

- 必须响应 `AbortSignal`，但不能把收到 signal 等同于外部副作用已经停止；
- 只能使用 admission 后的 capability handles；
- 可以报告有界、已脱敏的 live progress；
- 可以通过 artifact sink 创建不暴露绝对路径的 artifact ref；
- 可以注册 LIFO finalizer；
- 不得直接写 Session、发送 renderer IPC 或自行提交 terminal state。

执行器正常返回 `completed` 或 `failed`。抛错、Promise 拒绝和无效返回值会形成失败候选。归一化时首先检查调用方显式标记的结果未知，其次检查取消信号，最后才按失败或工具体结果处理。单凭异常名 `AbortError` 不会把状态改成 `aborted`。

### 7.7 Post hooks、finalizers 与 Core normalization

Body settle 后按以下顺序处理：

1. 已进入工具体的结果经 `tools/post-execute` 修饰展示。
2. 执行器通过 `defer()` 注册的清理按后进先出顺序执行。
3. Core 保留原始状态和失败信息，归一化并脱敏。
4. 按本次调用与批次预算裁剪输出，按需转存完整正文。

Post hook 可以修饰摘要、detail 与输出，不能改写 executor 的 status/failure，也不能：

- 把 body failure、abort 或 deny 提升为 completed；
- 替换 `callId`、`pluginId`、`name` 或 definition provenance；
- 删除平台 redaction；
- 再次调用 body；
- 直接提交 Journal / Surface。

裁剪不得只删除中间内容后伪装成完整输出：被裁剪的 model output 必须明确标记，并在需要保留完整结果时写入 Session-owned artifact。禁止用 renderer 可见的临时绝对路径代替 artifact ref。

裁剪有两个来源：固定的字节上限（保证一条结果写得进 Journal），以及 Agent Loop 经 `ToolPreparedEnvironment.modelOutputBatchChars` 给这一批调用的合计字符额度（保证这一批放得进上下文窗口）。裁剪不改变 body 的 status 和 failure。具体数字、一批内部怎么分配见[工具输出与引用](../tool-system/agent-tool-output-references.md)的「工具结果的体积上限」。

Post hook 和 finalizer 的异常记录在 `finalizerFailures`，后续 LIFO 清理和有序提交仍执行；不得以清理失败伪造 body 的执行成败。纯观测使用注册时隔离的 Cordis emit 监听。

### 7.8 Ordered Journal commit

每个模型 tool-call batch 在 prepare 时按模型顺序获得连续 commit slot。Body 可按 concurrency policy 并行 settle，但 terminal candidate 只能在所有更早 slot 已提交后进入 Journal。

[Loop 写入](../../../packages/core/agent-loop/src/loop.ts)的 `tool/result` 用 `callId` 关联调用。事件数据包括 `pluginId`、`name`、`status`、`summary`、`modelOutput`、`detail`、`artifacts`、`failure`、`renderer`，按需带 `approvalMode` 和 `approvalReason`。Surface 从该事件派生。`durationMs` 和定义版本信息没有写入这条记录。追查定义版本用第 7.5 节的分发事件，早退的调用可能没有这条事件。

Invalid args、policy deny、approval deny、checkpoint failure、body failure 和 abort 同样占用并最终关闭自己的 slot，避免较早失败永久阻塞后续结果。

已经接纳的终态不得改写。提交失败时本轮不能伪造结果或进入下一步。持久化仍可用时，Loop 尝试补齐未结调用并结束本轮，后续回合仍可能运行。持久化已经阻断时须先恢复。分发记录存在却没有可用结果时按[恢复判据](agent-spec-dsh-event-model.md)处理。

下一 Step 或下一次 LLM dispatch 前，persistence policy 必须 flush 已提交的有序结果前缀。

## 8. 并发合同

`concurrency` 是安全能力声明，不是性能提示：

| 值 | 语义 |
|---|---|
| `exclusive` | 串行执行，隔开相邻的并行组。未知工具在 Loop 可见性检查时整批拒绝 |
| `read-only` | 只读、无外部写副作用，可以进入有界并行池。 |
| `declared-safe` | 执行器还须声明 `concurrencySafe`。调度器按相邻可并行项分组 |

[调度器](../../../packages/core/tool-runtime/src/scheduler.ts)在组内依次完成准入，工具体并行上限可设为 1–4，默认 4。以下顺序仍由 Core 维护。

- tool-call 顺序和 commit slot；
- policy 与 approval 绑定；
- dispatch-boundary checkpoint；
- terminal Journal / Surface 顺序；
- concludes-turn、additional context 和下一 Step admission。

插件漏报共享写资源属于 ABI 违规。Runtime 可以把任何类别降级为 `exclusive`，不能把未声明工具自动升级为并行。

## 9. 取消、卸载与失败语义

### 9.1 状态

`tool/result.status` 的取值如下。

- `completed` 表示工具体成功，展示钩子或清理错误另记在运行时的 `finalizerFailures`。
- `failed` 表示执行、参数、检查点或结果校验失败。
- `denied` 表示作用域、策略、权限或审批拒绝。
- `aborted` 表示调用按取消路径收束。不能据此断言所有外部副作用均已回滚。
- `outcome-unknown` 表示外部结果无法确认。显式标记结果未知时，它优先于普通取消。

`running` 只供运行中投影使用。冷恢复的 `tool/recovery-outcome` 另有 `not-started` 和 `outcome-unknown`，详见[事件模型](agent-spec-dsh-event-model.md)。

### 9.2 取消矩阵

| 取消时点 | Body 是否可运行 | 终态 |
|---|---:|---|
| prepare / validation 前 | 否 | `aborted` |
| 权限或审批等待中 | 否 | 按实际路径为 `aborted` 或 `denied`，核对返回的审批决定 |
| Core 最后一次检查信号时已取消 | 否 | 按取消处理，通常为 `aborted` |
| 此后到 checkpoint 完成之间 | 可能 | 资源提取、授权审计和派发记录等异步步骤还可能进行。通过屏障后复查工具范围、使用过的进程授权和模式，未必再次检查取消信号 |
| checkpoint 后、执行器调用前 | 可能 | 屏障后不保证再次检查 signal，执行器须处理已经取消的信号 |
| body 中只有普通取消信号 | 可能已执行 | 归一化为 `aborted`，仍应核对外部结果 |
| body 中，调用方以 `outcomeUnknown: true` 取消 | 未知 | `outcome-unknown` |
| terminal commit 后 | 已结束 | 无状态变化；取消为 no-op |

取消不是回滚，也不保证 exactly-once。具有副作用的 `outcome-unknown` 只能由用户显式确认后用新 `callId` 重做。

### 9.3 插件 unload / Runtime shutdown

正常卸载顺序固定为：

1. registration 进入 `draining`，停止新 preparation；
2. 取消尚未发布的 setup 和插件自有后台工作；
3. 等待 prepared / executing lease settle；
4. 可按插件声明和 Runtime shutdown policy 请求协作取消；
5. lease 为零后释放 executor、subprocess、socket、timer 和 Fiber Effect；
6. registration 进入 `disposed`。

原地更新不能重绑在途调用。卸载或 Runtime shutdown 不得强制释放仍被 lease 使用的 executor。到达有界等待期限仍未 quiesce 时保持 fail-closed diagnostics；不能让任何新 registration 接管旧 call。进程级强制退出可以终止未完成工作，但下次恢复必须把越过 checkpoint 的调用标记为 `outcome-unknown`。

## 10. Result 与脱敏边界

Executor body result 分成三类数据：

| 数据 | 用途 | 规则 |
|---|---|---|
| `modelOutput` | 作为 Tool result 进入 Session Surface 和下一次模型请求 | 必须是 Core redaction 后的最终值；不得包含 credential 或 Host-only handle。 |
| `summary` / `detail` | 固定 Host 的 generic projection | 经过大小、schema 和 redaction 校验；不影响模型语义。 |
| `artifacts` | 指向 Session-owned 产物 | 只保存 opaque artifact id 和安全 metadata，不把任意绝对路径或可执行 URL 交给 renderer。 |

原始 model-generated args 已经作为 assistant tool call 成为 Session 事实；它们不是 credential 注入通道。Host-resolved secret 永不写回 args、progress、result、diagnostics 或 artifacts metadata。

Redaction 按单调并集工作：

```text
platform mandatory redaction
  UNION definition.sensitiveArgumentPaths
  UNION Host policy redaction
  UNION plugin additional redaction
```

插件只能增加敏感字段，不能解除平台或 Host 的 redaction。`argsSummary` 必须从已校验 args 经过该并集生成，禁止插件直接提供一段未经验证的“安全摘要”。

## 11. Hook 权限表

| 能力 | Pre-policy | Host approval | Executor | Post hook | Core |
|---|---:|---:|---:|---:|---:|
| 读取 immutable definition / args | 是 | 只读摘要 | 是 | 是 | 是 |
| 收紧 permission | 是 | 是 | 否 | 否 | 是 |
| 授予 Host capability | 否 | 仅批准既有 scope | 否 | 否 | 是，且受 Host ceiling 限制 |
| 调用 body | 否 | 否 | 仅一次 | 否 | 通过第 7.6 节选中的入口 |
| 写核心 Tool Journal event | 否 | 否 | 否 | 否 | 是 |
| 绕过 durability checkpoint | 否 | 否 | 否 | 否 | 否 |
| 产生 progress | 否 | 审批投影由 Core 产生 | 是 | 否 | 是 |
| 增加 redaction | 是 | 是 | 是 | 是 | 是 |
| 删除 redaction | 否 | 否 | 否 | 否 | 否 |
| 提交 terminal result | 否 | 否 | 否 | 否 | 是 |

## 12. 现有工具迁移合同

v2 迁移保留：

- executor 核心算法；
- Bash、文件、HTTP、Browser Bridge、搜索和图片工具的外部协议；
- 路径边界、防误写、输出上限、超时、错误分类和 secret 处理；
- 已验证的行为测试、fixtures 和真实 Host capability 集成。

v2 不保留：

- `createToolManager()` 的闭合集合和静态全局注册；
- 旧 `ToolManager` / `ToolScheduler` 生命周期；
- executor 返回 SessionEvent、Desktop preview 或 provider runtime bag；
- 工具直接调用 Electron IPC、审批弹窗或 renderer component；
- v1 autonomous / fs-watch 专用分支；
- 从可变 Context messages 反向拼 Session events 的 bridge。

Browser Bridge 的 Go 实现和协议保留，由 Host capability 提供连接；对应 tool plugin 只依赖窄化 capability，不持有 Electron main service。

## 13. 必须通过的合同测试

### 13.1 身份与注册

- 重复 `name` 注册失败且不替换旧 registration；
- registration unload / Runtime shutdown 期间，新 prepare 要么命中完整 active registration，要么稳定失败；
- disposed registration 永不再次被解析。

### 13.2 Prepared execution

- `prepare()` 与 unload 竞争时，要么拿到完整 lease，要么失败，不能拿到半套 chain；
- 审批等待期间 unload / Runtime shutdown 不改变 captured executor；
- `execute()` 第二次调用稳定失败；
- prepare 后未 dispatch 的所有异常路径释放 lease 和 commit slot。

### 13.3 安全顺序

- invalid args 时 policy、approval、checkpoint 和 body 调用次数均为零；
- policy deny 时 Host approval 和 body 调用次数为零；
- 必须人工审批而没有 Broker 时 fail-closed；
- checkpoint 失败时 body 调用次数为零；
- 自定义 hook 无法绕过 Core guard、approval、checkpoint 或 result invariant；
- approval 后 Host ceiling 收窄会拒绝调用。

### 13.4 并发与提交

- 后一个 body 先完成时，Journal / Surface result 仍按原 tool-call 顺序提交；
- 较早 call 的 deny、abort 和 failure 都能关闭 slot，不造成死锁；
- 未声明工具保持 exclusive；
- 下一 Step 在完整有序结果前缀 durable 前不能开始。

### 13.5 取消与恢复

- 每个取消时点符合取消矩阵；
- 显式标记结果未知的取消优先产生 `outcome-unknown`，仅收到 signal 的情况按取消路径处理。
- dispatch boundary durable、terminal 缺失的 cold recovery 不自动重试；
- unload 等待 lease，超时不切换 executor；
- 进程强退后的 repair 追加事实，不 truncate 原 Journal。

### 13.6 脱敏与投影

- platform、Host、definition 和 plugin redaction 只能做并集；
- credential 不出现在 args summary、progress、model output、detail、artifact metadata 或 diagnostics；
- artifact 只向 renderer 暴露 opaque id；
- executor 不能直接构造 renderer payload 或核心 terminal event。

## 14. 实现入口

定义校验见[工具定义](../../../packages/core/tool-runtime/src/definition.ts)，权限与执行见[准备和提交](../../../packages/core/tool-runtime/src/prepared-execution.ts)，写入字段以 [CoreEventDataMap](../../../packages/util/shared/src/runtime-v2/core-events.ts) 为准。调整模块、并发上限或日志采样时，仍须保留统一检查点、审批路径、不可变定义和有序提交。
