# ActSpace v2 Agent Core 目标边界

本文定义什么必须由 ActSpace 拥有，什么允许由插件替换。

## 1. 决策

ActSpace v2 不直接依赖以下 DSH Agent Core 包：

- `@deepseek-ai/dsh-scope`；
- `@deepseek-ai/dsh-session`；
- `@deepseek-ai/dsh-system-prompt`；
- `@deepseek-ai/dsh-tools`；
- `@deepseek-ai/dsh-agent`；
- `@deepseek-ai/dsh-agent-loop`；
- `@deepseek-ai/dsh-llm`。

DSH Agent Core 是参考实现、行为规格和测试来源，不是 ActSpace 的产品语义依赖。ActSpace 在 DSH Cordis runtime family 上实现自己的 Agent Core，并拥有 Session、Host、插件 ABI 和兼容性。

这组 DSH 能力也不应笼统称为「全部是普通插件」：`dsh-scope` 是库级作用域原语；`dsh-llm` 既定义词汇与 Adapter seam，也提供可由 Loader 装载的 LLM Runtime Service；`dsh-agent-loop` 则是默认 Agent 实现插件。ActSpace 应同样区分稳定领域契约、库原语、Cordis Service 和可替换 Provider。

## 2. Trusted Boot、Core 原语与 Provider

分三层。Trusted Boot 负责插件 ABI 与契约版本、Root Context 与 ResolvedComposition manifest、Loader settlement、Startup Validation、诊断和 shutdown。Host 应用服务负责 App Service、TaskLedger、Run 调度、Harness 选择和租约。Core 原语与 Provider 包括 Scope、Session Journal 与持久化、Event Codec 兼容、System Prompt 与请求组装、Tool Runtime、LLM Registry 与 Adapter、Agent Registry 和 Agent Loop。

Trusted Boot 不提供具体工具、Provider、Prompt 或产品工作流，也不维护全局 Composition Generation。Scope 等领域原语由 ActSpace 定义；以 Cordis Service 形式提供的 Core Provider 可以替换，但 Base Profile 必须提供完整默认组合。「可替换」不意味着运行时可以在缺失 required provider 时继续假装健康。

## 3. 模块职责

| 模块 | ActSpace v2 职责 | 不承担 |
|---|---|---|
| Scope | opaque identity、父子 chain、layered registry、ancestor visibility/shadow、event carrier、scope-owned quiescent disposal | 权限沙箱、任意 Cordis Service 继承承诺 |
| Session | append-only facts、Surface、request snapshot、flush、resume、fork 和 recovery | Renderer state、第二份 Trace、可变 Context messages |
| System Prompt | section、动态 context、tool schema 的确定性组装 | Conversation 所有权和 secret 解析 |
| Tool Runtime | definition registry、参数验证、策略、审批 seam、prepared execution lease、staged execution、结果归一化 | 具体 Desktop preview、静态全局注册 |
| LLM | 稳定 Message/Stream/Failure/Usage 契约、Provider registry、one-shot PreparedCall | Provider SDK 类型泄漏和 Session 持久化 |
| Agent Registry | unpublished setup、live identity、Scope 和资源登记 | 默认 Loop 的具体 Turn/Step 算法 |
| Agent Loop | Turn/Step 驱动、请求组装、工具调度、终止和恢复事实 | Host UI、stdout、进程退出和物理存储编码 |

## 4. 必须保留的行为不变量

### 4.1 逻辑请求可重建

每次 Agent Loop 发出的逻辑 LLM 请求，其 messages、system、tools 和 call config 必须能从 Adapter dispatch 前的 Session 日志前缀重建。

凭据、`AbortSignal`、代理对象、HTTP headers 和 Provider 最终 wire payload 不进入 Session。它们由 Host credential resolver 和 Adapter 在调用时补齐。

### 4.2 稳定 Turn、Step 和 Tool 关系

- Turn 和 Step 必须有明确开始、结束和 interrupted/error 事实；
- tool call 必须在 body dispatch 前写入 Journal；
- tool result 必须引用对应 call，并保持模型调用顺序；
- 不要求「所有 call 先写完再写所有 result」，滚动并行池可以交错 start，但关系和提交顺序必须稳定；
- invariant validator 是 Session Core 内部、不可关闭的 admission 边界，不能只靠 TypeScript 类型或普通插件推定日志合法；Boot 另行检查 Base Profile capability 完整性。

### 4.3 有界并行、有序提交

只有明确声明 concurrency-safe 的工具 body 可以并行。参数物化、policy、approval、pre/post middleware、`tool/result`、additional context 和 concludes-turn 等提交阶段保持模型 tool-call 顺序。

未知、未声明、动态失效或会修改共享资源的工具默认 exclusive。并行分类是 fail-closed 的能力声明，不是性能提示。

### 4.4 副作用前 durability checkpoint

持久化 Runtime Profile 必须装载 durability checkpoint policy：

- LLM Adapter dispatch 前 flush 完整请求前缀；
- 顶层工具 body 前 flush 已记录的 tool call；
- 下一 Step 前 flush 上一步已提交结果。

checkpoint 失败时禁止下游模型请求或工具副作用。该语义不承诺 exactly-once；崩溃恢复仍需区分 not-started 和 outcome-unknown。

临时（ephemeral）会话可以关闭 crash durability，不得与 persistent Session 混用。CLI 结果用 `persistent` 字段标明是否落盘；Session Header 和诊断里没有对应标记。

### 4.5 所有贡献均有生命周期所有者

Prompt section、Tool definition、LLM route、event listener、timer、watcher、subprocess 和子插件都必须由 activation Effect 拥有，并提供可等待 disposer。插件不得绕过 API 写入静态全局 Registry。

卸载完成的定义是资源进入静止状态，不只是 Registry 中查不到一个名字。

### 4.6 完整构造后发布 Agent

Host 先打开 Session 并接纳 Task；RunFactory 再在 unpublished AgentScope 中完成工具、Prompt、Loop 初始化，最后发布 live Agent Handle。Run 结束时撤销 Handle 并释放 Scope，Session 保持可读。初始化失败清理本次资源；不能把 Session 与 Agent 描述成一个同时发布或同时销毁的对象。

### 4.7 Compaction 不破坏原始事实

Compaction 只能追加 summary、replacement 和结束事实来改变未来模型 Surface。它不能删除、覆写或偷偷重排原始 Session events。

### 4.8 单次 LLM 调用绑定同一 Adapter registration

每次调用通过 one-shot PreparedCall 捕获同一个 Adapter registration 并持有它的 activation lease，解析、defaults、重试策略和最终 dispatch 不跨 Provider 替换混用。旧 registration 进入 draining 后不接收新调用，它的 disposer 要等既有 dispatch / stream 完成或协作取消后，才能释放 SDK client、proxy 和其他资源。下一次调用重新解析路由。例外：同一 Step 的重试沿用首次 registration，即使它已经 draining。完整规则见 [LLM Core Pi](agent-llm-core-pi.md) 第 13 节。

### 4.9 单次 Tool 调用绑定同一 execution registration

Tool call 在参数物化、policy、approval、body dispatch 和 result finalization 之间不能切换到另一份同名工具实现；不能让旧定义通过审批后由新注册的 body 执行。lease 和卸载时的处理见 [Tool Runtime ABI](agent-spec-tool-runtime-abi.md)。

## 5. 请求组装

请求每一步都从 Session Surface 派生模型历史，不存在第二份可变、未持久化的 conversation。顺序是：组装候选，由 LLM Service 创建 PreparedCall，把请求记录写入 Session，通过 durability checkpoint 后才 dispatch 同一个 PreparedCall。

创建 PreparedCall 之后，调用边界必须用 `try/finally` 管理 activation lease：snapshot append、checkpoint、pre-dispatch abort 或其他异常都 release/cancel；dispatch 后由 stream settle 释放。不能让一次未发出的请求阻塞旧 Adapter 卸载。

## 6. Tool 与 Prompt 公共顺序

Tool Runtime 固定遵循：捕获 registration、参数验证、pre-policy、Host approval、不可绕过 guard、durability checkpoint、body、post/finalizer、按模型顺序提交 Journal。普通 waterfall hook 不能绕过 Session admission、approval outcome、checkpoint 或 invariant validator。

Context 来源先按顺序号、再按 id 执行，重复 id 会失败。系统提示词按层（core、profile、host、agent、plugin）和段内序号排序。要按模式区分提示来源。[Prompt 插件](../../../packages/context/prompt/src/plugin.ts)在 Chat 中只取用户级规则，不加载工作区规则和 Skill。其他模式按工作目录及禁用设置选择来源。请求从会话视图组装，不另持一份 conversation。

详细契约见：

- [Tool Runtime 公共契约](./agent-spec-tool-runtime-abi.md)；
- [上下文引擎规范](../上下文管理引擎设计/agent-context-engine.md)「来源」。

## 模块导航

目录与包规则见[包规范](agent-spec-package-layout-and-plugin-packaging.md)。Host/Harness/Run 组合与生命周期见[重构决定](agent-harness-host-refactor-decisions.md)，完整生产链见[启动链](agent-spec-dsh-plugin-assembly-and-agent-startup.md)。
