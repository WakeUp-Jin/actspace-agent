# LLM Core Pi 设计

## 1. 文档状态

本文是 Agent Loop、Host 和 pi-ai 当前调用链的维护入口。[适配器目标](agent-target-llm-adapter.md)保留领域边界和采用门禁。第 13 节明确区分现有重试和未实现的整段租约。真实服务商、打包后 Electron 与代理环境各自需要验收。

## 2. 适用范围

主循环每次尝试都组装上下文。首次准备时选定注册项和模型，重试沿用首次选择并重新取得租约。标题、摘要、自动审批、图片检查等辅助请求独立准备、计量。本文第 3、13 节的尝试序列适用于主循环。模型候选、用途、连接、密钥文件和移除规则见[模型管理](../model-context/agent-multi-provider-llm.md)。生成图片沿自己的工具链路执行。

## 3. 当前调用链

1. [主循环](../../../packages/core/agent-loop/src/loop.ts)创建 `requestId`，经 `agent/request` 取得消息、工具和请求目标，第一次用 `LlmService.prepareAsync`。重试见第 13 节。
2. 服务选定注册项，取得租约。适配器可在准备时解析连接、模型和选项，返回 `PreparedLlmCall` 所需的绑定。主循环检查容量，记录[请求快照](agent-spec-request-record.md)，完成派发前的持久化。
3. `llm/stream` 监听器可接管流，默认调用 `prepared.dispatch()`。仅看请求头或快照不能证明已经联网。正常 Host 经过 `HostModelRouter`、Node 适配器到 `PiAiAdapter`。
4. [PiAiAdapter](../../../packages/llm/llm-pi-ai/src/pi-ai-adapter.ts)在每次派发时按实际消息和连接选择传输实现（第 14 节）。普通直连和显式代理走 pi-ai。开始服务商 I/O 后不跨实现重发。
5. 消费统一的流事件，成功、失败或取消时归还租约。流式增量只作实时展示，最终内容与用量按[用量规范](../model-context/agent-token-usage-and-context-state.md)结算。

## 4. 责任边界

### 4.1 Agent Loop

Agent Loop 负责：

- 组装 prompt、历史消息和工具定义。
- 创建 request identity。
- 调用 `LlmService.prepare()`。
- 写入 request header/context snapshot。
- 消费统一的 `LlmStreamEvent`。
- 执行工具调用和下一步循环。
- 根据结构化 failure 执行 durable retry。

Agent Loop 不负责：

- 创建 pi-ai Provider。
- 判断 OpenAI、Anthropic 或其他协议的 wire 细节。
- 解析 Provider 原始事件。
- 读取或保存 API Key。

### 4.2 LlmService

`LlmService` 是 ActSpace 的运行时门面，负责：

- 管理 route registration。
- 捕获一次调用使用的 registration。
- 校验 route 和 model 的基本匹配关系。
- 合并 route defaults 与 request options。
- 将凭据交给当前路由的适配器，Host 的绑定时机见第 12 节。
- 生成 `PreparedLlmCall`。
- 维护 activation lease，保证 replacement/shutdown 不提前销毁正在使用的 Adapter 资源。

它不负责具体 Provider 的消息序列化。

### 4.3 PreparedLlmCall

`PreparedLlmCall` 是一个一次性、registration-bound 的调用句柄，不是 health check，也不是发送前的网络探测。

它的职责是把一次调用需要保持一致的事实固定下来：

- route identity。
- exact model。
- request defaults 和显式 options 合并结果。
- retry policy。
- Adapter registration/generation。
- 可安全记录的模型事实，例如 context window。
- activation lease。

`prepare()` 做本地校验和路由绑定，不发起 Provider 请求。`dispatch()` 使用本次绑定发送请求。准备成功只说明本地条件满足，服务端仍可能拒绝密钥、代理或模型。

取得租约后若组装、容量校验、快照写入、检查点或派发前钩子失败，必须释放调用。监听器返回自有流且从未调用默认派发时，主循环在读完流或读失败后释放。已派发后由流的结算路径负责归还。见[一次性调用](../../../packages/llm/llm-service/src/prepared-call.ts)。

### 4.4 LlmAdapter

`LlmAdapter` 是 ActSpace 的 Provider route contract。它只暴露 ActSpace 类型：

- `LlmMessage`
- `LlmStreamSource`
- `LlmUsage`
- `LlmFailure`
- `LlmRequestModelFacts`

公共声明不能暴露 pi-ai、OpenAI、Anthropic 或 `undici` 类型。

Adapter 需要支持：

- route registration。
- exact model facts resolution。
- 一次调用的 Adapter generation 绑定。
- request-scoped credential 和 abort signal。
- stream、dispose 和必要的 cancel。

## 5. PiAiAdapter 设计

### 5.1 直接使用 pi-ai

常规请求用 `packages/llm/llm-pi-ai/src/pi-ai-stream.ts` 的 `streamPiAi` 调用 `streamSimple`。按需加载公开 ESM 入口，转换消息和产物，传递请求信号和认证信息。依赖版本与补丁见第 17 节。

### 5.2 Provider construction

1. 地址唯一命中内置服务商时按第 17 节复用，凭据仍由 ActSpace 提供。
2. 其他连接用实际协议和地址自建 Provider。兼容实现的进入条件单独看第 14 节。不能从代理配置或模板名推断采用哪套实现。

### 5.3 Model construction

使用实际模型 ID、协议、地址、输入能力、上下文和输出预算构造 SDK 模型。SDK 构造所需的占位值不能补成历史能力或用户账单。目录缺少条目时，已配置且协议能处理的模型仍可能被使用，候选规则见[模型管理](../model-context/agent-multi-provider-llm.md)。

### 5.4 Stream mapping

pi-ai 的事件在 Adapter 内转换为：

- `text-delta`
- `reasoning-delta`
- `tool-call-delta`
- `done`
- `error`
- `aborted`

工具参数按调用身份组装，禁止按全局字符串拼接。要覆盖缺少终态的异常流和同一批次交错的多个调用。结算失败不执行不完整的工具调用。

### 5.5 Request options

- Host 的任务输入校验档位枚举。具体模型和协议的支持程度需单独验证，不能假定不支持的档位都会在本地被拒。推理开关、显式档位与自动模式的请求体差异见第 17.4 节。
- pi-ai 明确传入 `maxTokens` 时使用该选项，否则最多取 32,768，若模型事实给出更低上限则取低值。
- 会话的 `speed` 缺省时跟随模型，`default` 明确取消加速请求，`fast` 请求加速。Host 在 prepare 时按当前连接与模型的能力解析，重试复用已准备的选项。请求钩子改投其他模型或路由时改用新目标的默认值。
- 只有有效速度为 Fast 时，pi-ai 和代理传输才在 OpenAI Chat Completions / Responses 的请求体写入 `service_tier: "fast"`。其他情况省略，保留服务商原有默认行为。思考开关和推理强度不受影响。
- SDK 内部 retry 关闭，避免一次 ActSpace dispatch 对应多个不可见 wire attempt。
- request-scoped `AbortSignal` 始终传到 pi-ai。
- Anthropic 缓存参数见第 16 节。

## 6. PreparedLlmCall 与 Adapter generation

[适配器契约](../../../packages/llm/llm-service/src/adapter.ts)用 `ResolvedLlmRequest` 表达已解析的请求。适配器可提供 `prepare`，其返回的 `LlmPreparedAdapterCall` 带请求、`dispatch` 和可选的 `forAttempt`、`cancel`。注册及租约归 [LlmService](../../../packages/llm/llm-service/src/service.ts)。

- 每次尝试对应一个新的 `PreparedLlmCall`。同一个句柄只能派发一次。放弃未派发调用用 `release()`，已派发流用 `abort()`，由实现调用可选的取消钩子。
- 注册项被替换后，新准备的请求走当前项。正在使用旧项的调用持有原租约。一次尝试的租约不会自动覆盖两次尝试之间的退避。
- 模型身份和凭据的绑定见第 12 节，重试保留哪些字段见第 13 节，持久回放身份见第 15 节。注册编号不充当持久回放的兼容依据。

## 7. Legacy transport 边界

`LegacyProxyWireEngine` 是 `PiAiAdapter` 内部的兼容传输实现。类名中的 Proxy 保留了历史命名。实际选择条件只在第 14 节维护。两条路径使用同一套 ActSpace 消息、流、失败、用量和取消语义。

必须按请求隔离认证、代理和错误脱敏。不改进程全局 dispatcher，不依赖私有 SDK 入口。上游数据缺失需通过可审查的版本化补丁处理，见第 17.1 节。

## 8. 错误、Usage 与 Replay

### 错误

[失败分类](../../../packages/llm/llm-service/src/failure.ts)覆盖认证、权限、额度、限流、服务端、代理、网络、超时、中止、上下文溢出、非法请求、异常流、能力不支持和未知。能取得响应、HTTP 状态、Retry-After 或原始 cause 时优先保留结构化信息。部分终态只有错误文本，分类与脱敏要兼顾。

### Usage

保留输入、输出、缓存读写、推理用量以及可证明的实际金额或估算。空值和真实零分开。价格快照、币种与来源见[计价规范](../model-context/agent-model-catalog-and-usage-cost.md)，请求和辅助调用的关联见[用量规范](../model-context/agent-token-usage-and-context-state.md)。

### Replay state

普通消息与工具调用必须能独立重建。适配器私有信息按第 15 节处理。

## 9. 测试策略

### 自动化

- 租约覆盖准备成功、重复派发、监听器接管、写入失败、流完成、中止、释放、路由替换和服务关闭。分别验证停止接新请求和完全释放旧注册的场景。
- 对照三种协议检查消息、工具参数交错、图片输入、思考与签名、输出预算、取消、异常流、凭据与错误脱敏。观察请求级代理并发时的隔离。覆盖兼容实现的全部进入条件及排除条件。
- 对照请求体、快照和结算事实，区分供应商实报、估算与未知，核对缓存、重试和回放。详见[适配器采用门禁](agent-target-llm-adapter.md)。

### Real-provider gates

自动化测试通过不代表真实 Provider 已验收。真实门禁需覆盖直连、代理、工具调用、reasoning replay、usage、错误、打包后的 Electron 运行时和并发 transport isolation。

## 10. 迁移原则

每次替换传输实现都保留同一 ActSpace 契约的对比样例。若代理、错误、回放或生命周期仍有差距，记录适用范围和待验项，不能用跨后端重发掩盖失败。

## 11. 成功标准

Agent Loop 只依赖 ActSpace 类型。外部依赖、协议差异和兼容分支保留在适配器内。真实服务商是否接受请求、恢复的签名和代理连接，须与离线测试分开报告。

## 12. Host 准备、连接与凭据

独立 Host 建立[连接表](../../../packages/host/agent-host/src/node-ports/model-connection.ts)时读取可用连接的凭据。[HostModelRouter](../../../packages/host/agent-host/src/node-ports/model-router.ts)注册 `default`、`utility`、`auto-review`，准备时选定连接，派发时用绑定的 Key 和 Base URL。主循环同一步重试沿用原绑定。换 Key 或更新连接影响后续新准备的调用。一次性 CLI 环境模型另有直接注册入口。

通用 `PreparedLlmCall.dispatch` 会按 `credentialRef` 调用凭据解析器，但 Host 可在适配器里补入实际密钥。出站前按最终凭据建立请求级脱敏器，两条传输路径都用它处理失败。不能向日志、快照或诊断写入 Key、认证头和带凭据的地址，见[安全约束](../../SECURITY.md)。

请求快照只保留可公开的身份、模型能力和准备元数据。计价依据交给适配器，在返回用量的 `costProvenance.pricingSnapshot` 查看，`snapshot.prepared` 不含价格。请求级路由与版本见第 17.6 节。

**待确认的凭据轮换要求**　原设计允许派发时读取同一连接的新 Key，保留准备时的地址、代理和计价倍率。若连接已撤销或无法解析，应返回结构化失败，禁止切换到默认连接。当前 Host 在准备之后和主循环重试时均不重读该连接的 Key。不能据此保证撤销或轮换对已准备的请求立即生效。

### 连接失败说明

重试条件见第 13 节。
- 两个 wire engine 用同一个 `transport-failure.ts` 识别 timeout / timed out / time-out 以及 `UND_ERR_CONNECT_TIMEOUT`、`ECONNREFUSED` 等 `cause` 里的 Node 错误码，并在 failure message 里写出目标主机，同时记录 `causeCode`。pi-ai 的终态 error 事件只带 `errorMessage`，拿不到 `cause`，此时主机取自 baseUrl。

## 13. 重试 generation 所有权

### 当前实现

1. 主循环每次重组上下文并调用 `agent/request`。消息和工具可逐次改写，路由和模型只在第一次采纳。首次改投时重新组装，移除旧的加速选择。
2. 已中止或有可观察增量时不重试。`agent/request-error` 可以要求中止，也可显式提供 `retry.delayMs`。未指定延迟时采用[重试策略](../../../packages/llm/llm-service/src/retry-policy.ts)。默认只重试标为可重试的网络与超时错误，包括首次在内最多 3 次。两次退避基准为 1 秒、2 秒，和 Retry-After 取较大值，最长 30 秒。路由可自定义策略，钩子显式给定延迟可越过默认判断。
3. 退避期间不持有适配器租约。退避被取消就没有下次 `llm/retry-started`。下一次尝试以新请求 ID 调 `prepareCapturedAsync`，沿用首次注册项、模型和准备好的选项，通过 `forAttempt` 派生绑定，重新取一次租约。
4. [租约实现](../../../packages/llm/llm-service/src/activation-lease.ts)允许已捕获的调用在 draining 时重新取租约。若旧项已经 disposed，会失败。常规 Run 还持有 Harness generation 的租约，两层生命周期应分别核对。
5. 此规则不覆盖所有辅助请求。例如[图片检查](../tool-system/agent-image-inspection-tool.md)每次重试都会重新准备，路由和配置可能已更新。

### 尚未实现的目标

`LlmRetryScope` 设想用一份租约覆盖整个逻辑请求和退避。`request-hook-retry.test.ts` 的 `beginDrain` 用例没有证明退避时完全注销也能成功。验证时需区分路由替换、停止接新请求、彻底注销和退避取消。后续处理见[技术债](../../exec-plans/tech-debt-tracker.md)。

## 14. Backend 采用矩阵

| 每次派发前的条件 | 实现及原因 |
|---|---|
| 实际端点匹配官方 OpenRouter，配置协议为 Completions 或 Responses | `LegacyProxyWireEngine` 读取可验证的费用字段 |
| 消息含图片，`wire.providerId === "deepseek"`，协议为 Completions，且有 `deepSeekFiles` | `LegacyProxyWireEngine` 走专用文件上传 |
| 其他情况，包括仅配置了代理 | `streamPiAi`，代理经请求级 `fetch` 传给 SDK |

`wire.providerId` 可能取自连接编号。新建的 `deepseek-…` 与字面值 `deepseek` 不相等，即使地址命中内置服务商也不必然走 Files。新增、旧连接和临时 CLI 入口需要分别核验，见[技术债](../../exec-plans/tech-debt-tracker.md)。

## 15. Replay 持久化与恢复

思考块可以携带 `replay` 信封。[转换](../../../packages/llm/llm-pi-ai/src/pi-ai-stream.ts)只在 `schemaVersion === 1`、`adapterFamily === "pi-ai"` 且服务商、实际协议、模型 ID 都匹配时，采用信封里的 `thinkingSignature`。跨模型或跨服务商时保留普通内容。

边界有两处。DeepSeek 特定 Completions 线路使用 `reasoning_content` 标记。只有旧 `signature` 而没有信封时仍可能透传签名，无法承诺相同的身份隔离。分别测试新旧记录、未知版本、重启、切换连接和工具回放，真实服务能否接受另验。


## 16. 按模式选择 Claude 提示缓存

Agent Loop 在每次准备请求时设置 `LlmRequestOptions.cacheRetention`：Chat 使用 `long`（1 小时），Plan、Agent 等其他模式使用 `short`（5 分钟）。模式切换从下一次请求生效；同一次请求的重试复用已准备的选项。缺少模式策略的辅助请求默认短缓存。

Host 在准备 Anthropic Messages 调用时优先采用连接的 `promptCacheMode`。`short` 和 `long` 分别固定短、长缓存，`off` 映射为 `none`。未设时才取请求选项，再退到短缓存。设置页的缺省展示与实际模式可能不一致，见[连接详情](../frontend/front-设置页规范.md)。

- Anthropic Messages 直连与代理均通过 pi-ai 传 `short / long / none`，`long` 对应一小时。
- OpenRouter 官方 endpoint 的 `anthropic/*` Chat Completions：兼容 backend 在请求顶层发送 `cache_control: { type: ephemeral, ttl: 1h | 5m }`，让服务端自动推进多轮缓存边界；关闭时省略。继续保留 provider-reported cost。
- 其他协议按各自实现处理，不能依据模型名推断一定发送缓存参数。

请求参数正确不代表每次都能命中；缓存最小长度、前缀一致性、有效期和上游路由仍由服务商决定。官方依据：[OpenRouter prompt caching](https://openrouter.ai/docs/guides/best-practices/prompt-caching)。本地回归覆盖模式策略、关闭优先、直接/代理请求体、真实 pi-ai 序列化，以及账单和 usage 不回退；真实服务商命中另行验收。

## 17. pi-ai 1.5.0 与复用内置服务商（2026-11-08）

> 起因是外部 PR #34（OpenCode Go）：同一个服务商下不同模型走不同协议、还要带会话请求头，这些 pi-ai 内置服务商已经做好，我们自己拼 Provider 做不到。

### 17.1 依赖

- `@earendil-works/pi-ai` 0.82.1 → 1.5.0；`openai` 6.26.0 → 7.19.0、`@anthropic-ai/sdk` 0.91.1 → 0.129.0，与 pi-ai 自带版本一致，兼容 backend 和 pi-ai 用同一份 SDK。openai 7 唯一的破坏性改动是要求 Node 22；Electron 39.8.10 自带 Node 22.22.1，满足 pi-ai 的 `>=22.19`。
- 用量补丁按原规则移植为 `patches/@earendil-works__pi-ai@1.5.0.patch`：1.5.0 仍会把缺失的 usage 填成 0，补丁照旧在三种协议的原始 usage 边界附带 `actspaceWireUsage`（见[目录与费用设计](../model-context/agent-model-catalog-and-usage-cost.md)）。

### 17.2 什么时候复用内置服务商

先按第 14 节选择传输后端。只有进入 `streamPiAi` 才按地址查内置服务商。去掉 Base URL 末尾的 `/` 后，地址与内置模型地址完全一致且唯一归属一个服务商时复用该服务商。未命中时走自建 Provider。

- 匹配不看 ActSpace 的服务商 ID 或模板 ID。自定义连接填入内置地址时也可能命中。
- 地址表是 `packages/llm/llm-pi-ai/src/builtin-providers.ts` 里的静态表（Base URL → 内置服务商 id），只收我们支持的三种协议、且地址里没有占位符的条目。测试从 `builtinProviders()` 现算一遍并与静态表比对，升级 pi-ai 时表不一致就失败。属于多个内置服务商的地址（目前只有阿里 token-plan 国际站）不收。
- 例如默认 OpenCode Go 地址在表中。默认 OpenRouter Chat 先被选入兼容后端，查到同地址的内置实现也不能说明该次调用经过它。
- 只加载用到的那一个服务商模块（`@earendil-works/pi-ai/providers/<id>`，实测约 33 ms、2 MB），不导入 `providers/all`（约 58 ms、11 MB）。

### 17.3 模型从哪里来

复用时，pi-ai 的 `Models` 里注册一个包装 Provider（DSH `reuseCatalogProvider` 同款）：id 与名称用内置服务商的，`auth.apiKey` 用 ActSpace 的请求级凭据解析器，`getModels()` 只返回本次请求的一个模型，`stream` / `streamSimple` 转给内置服务商实例，不复制。内置服务商自己的会话请求头（OpenCode `x-opencode-session`）、按模型分协议、兼容开关因此全部保留。

| 情况 | 协议与地址 | 思考参数、兼容开关 | 上下文、最大输出、输入类型 |
|---|---|---|---|
| pi-ai 认识这个模型 id | 取 pi-ai 模型的 `api` 和 `baseUrl`（同一服务商下不同模型可以不同） | 取 pi-ai 模型的 `reasoning`、`thinkingLevelMap`、`compat`、`headers` | 取我们的设置（含用户修改）；我们没有时用 pi-ai 的 |
| pi-ai 不认识（新模型、中转自定义名） | 取连接的协议和 Base URL | 不带 `compat`，请求格式由 pi-ai 按服务商 id 与地址自动识别（如 `max_tokens`）；思考参数仍按 ActSpace 规则（见 §17.4） | 取我们的设置 |

- 价格不变：仍由 ActSpace 的价格快照计算，pi-ai 模型里的 `cost` 不用。
- 去掉 pi-ai 模型里的 `allowedFallbackModels`（如 `claude-fable-5` 配了服务端改用 opus）：请求只用用户选的模型，价格快照和回放身份才对得上。
- 实际协议以最终模型的 `api` 为准：图片消息准备、usage 的缓存口径、回放身份都用它，不用连接上配置的协议。
- 兼容 backend 的选择（§14）仍按连接协议在 Provider I/O 前决定；官方 OpenRouter 的 Completions / Responses 连接照旧进兼容 backend，不会因为 pi-ai 把 `anthropic/*` 标成 Anthropic 协议而改道。

### 17.4 思考参数

- 传给 pi-ai 的档位在 `reasoning: false` 时省略，显式开启且无档位取 `high`。`ultra` 在 SDK 入参映射为 `max`。已知内置模型由 SDK 按模型生成参数，只有开关和档位都未指定时，才在 `onPayload` 清掉 SDK 推断的推理字段。
- 未知模型走 `withReasoningPayload`。仅 `providerId === "custom"` 时先清除旧字段，再依协议改写。兼容后端直接用 `reasoningPayload`。这里用原始请求选项，不能套用 SDK 的档位转换。规则见[推理参数](../../../packages/llm/llm-pi-ai/src/reasoning-options.ts)。
- 对未知模型的 Anthropic Messages 请求，只有传输层的 `providerId` 恰为 `custom`、思考未关闭且指定档位时，这段逻辑才写入 adaptive thinking 和 `output_config.effort`，接受 `low`、`medium`、`high`、`xhigh`、`max`。显式关闭则写 `disabled`。Host 传入的可能是带后缀的连接 ID，如 `custom-…`，不满足字面值条件。验证时分开检查已有连接和新建连接的实际请求。

### 17.5 代理

pi-ai 1.5.0 的三个协议实现都把请求级 `fetch` 传给 SDK client。代理连接改为：从 `ProviderProxyPool` 取该代理地址的 `fetch`，作为 `fetch` 选项传给 pi-ai；不改全局 dispatcher。代理本身不再是进入兼容 backend 的理由；仍进兼容 backend 的只有官方 OpenRouter 的 Completions / Responses（账单金额）和配置了文件上传的 DeepSeek 图片请求，这两条照旧在兼容 backend 里走代理。代理连接失败仍归类为 `proxy`。

### 17.6 回放身份

- 信封里的服务商来自实际 wire 身份，可能是连接编号。传给 SDK 的历史 assistant 消息则用最终的 pi-ai 服务商、协议和模型。无信封时的限制见第 15 节。
- `request/context` 的 `snapshot.prepared` 保存 `registrationId`、`adapterVersion` 和 `defaults` 等，其中 `defaults` 来自首次准备的请求选项。`request/header` 记录模型、路由、容量与尝试序号等。
- 版本取注册项最外层的适配器。普通 Host 为 `actspace.host-model-router.v2`，临时 CLI 模型直接注册 Node 适配器时为 `actspace.cli-pi-ai.v3`。单独构造 `PiAiAdapter` 才默认 `pi-ai-1.5.0`。

### 17.7 新增服务商的做法

添加模板时检查 `PROVIDER_TEMPLATES` 的默认协议、Base URL、图标和目录服务商 ID，再按第 14 节与第 17.2 节分别验证传输后端和内置地址匹配。未命中内置服务商时按自定义连接处理。

### 17.8 验证

- 自动化：地址表与 pi-ai 一致；复用 / 不复用的选择；认识与不认识的模型各取哪些字段；多协议服务商按模型分协议并带会话头；思考参数由 pi-ai 生成（DeepSeek、Kimi、Anthropic、OpenAI Responses 各一例）；代理 `fetch` 被使用且直连请求不受影响；回放签名在同模型下保留；用量补丁的全部既有测试；兼容 backend 在新版 SDK 下的既有测试。
- 真实服务商与打包后的 Electron 运行时由用户验收，不以自动化代替。
