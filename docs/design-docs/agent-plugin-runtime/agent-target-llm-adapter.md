# ActSpace v2 LLM Adapter 目标设计

本文保留采用第三方模型适配器时的契约与验收门禁。当前调用链、协议选择和兼容分支只在[LLM Core Pi](agent-llm-core-pi.md)维护。真实服务、生产包与并发代理隔离需要独立证据。

## 1. 决策

采用 `@earendil-works/pi-ai` 提供常规模型传输和部分能力元数据。Agent Loop、会话、Desktop、CLI、工具和 IPC 使用 ActSpace 公共类型。安装、启停、用途、凭据和回退策略由 ActSpace 控制。

## 2. DSH 参考边界

借鉴 DSH 在适配器内转换领域消息与流的做法。涉及思考内容、签名、用量、费用和结构化错误时，必须以本仓库契约验证转换前后的信息保留。

## 3. 采用与保留矩阵

| 能力 | 归属 |
|---|---|
| 三种协议的请求与流、兼容传输选择、请求级代理 | [LLM Core Pi](agent-llm-core-pi.md)第 7、14、17 节 |
| 模型连接、默认选择、目录与价格 | [模型管理](../model-context/agent-multi-provider-llm.md)、[模型目录与费用](../model-context/agent-model-catalog-and-usage-cost.md) |
| 凭据与失败脱敏 | Host 和适配器，见[安全约束](../../SECURITY.md) |
| 消息、工具定义、附件引用和请求估算 | [上下文引擎](../上下文管理引擎设计/agent-context-engine.md)。图片生成保留独立工具 |
| 结算、重试与诊断 | 主循环和[用量投影](../model-context/agent-token-usage-and-context-state.md)，辅助请求独立计量 |

## 4. ActSpace LLM 契约

上层稳定契约至少表达：

- provider route、model 和 resolved capability；
- text、reasoning、tool call 和必要 signature/replay state；
- stream delta、done、aborted 和 error；
- input、output、cache read/write、reasoning token 和 cost；
- stop reason 与原始 provider stop reason；
- HTTP status、rate-limit、auth、quota、proxy、network、context overflow 和 malformed stream 等结构化 Failure；
- request-scoped `AbortSignal`；
- one-shot PreparedCall identity。

公共契约不得暴露 OpenAI、Anthropic 或 pi-ai SDK class。Provider-specific metadata 只能进入版本化、可选的 Adapter-private replay state。

压缩是单独的辅助请求，路由优先级和失败处理见[上下文压缩](../上下文管理引擎设计/agent-context-compaction.md)。

## 5. one-shot PreparedCall

- 每次准备捕获一个注册项并持有本次租约。准备、持久化和派发不能混用两个注册项。一个调用最多派发一次。放弃未派发的调用要 `release()`，已派发的流用 `abort()`，适配器的 `cancel` 钩子可选。
- 主请求在派发前写快照并完成检查点。`registrationId`、`adapterVersion` 和 `defaults` 在 `request/context` 的 `snapshot.prepared` 中。版本取外层注册项，具体值与保留范围见[LLM Core Pi](agent-llm-core-pi.md)第 17.6 节。
- 注册项停止接新请求后要等活动租约结算或协作取消。已经捕获的项与全新准备应分别验证。

## 6. Credential 与 Secret

公开描述只携带引用。Host 准备时可以绑定实际连接，服务的解析结果可能还没有最终凭据。失败、日志、诊断和命令输出均须按最终出站信息脱敏。会话不保存密钥。

## 7. Retry 所有权

禁用 SDK 隐式重试，保持尝试次数可观测。主循环记录重试决定和延迟，不重放已经发生的工具副作用。重试期间的注册、租约、取消和策略例外见[LLM Core Pi](agent-llm-core-pi.md)第 13 节。图片检查等辅助路径单独验证。

## 8. Usage 与 Cost

保留可用的部分用量与显式零。区分真实账单和估算。禁止按当前目录重算历史，见[计价规则](../model-context/agent-model-catalog-and-usage-cost.md)。

## 9. 代理隔离

代理按连接启用，传输只影响当前请求，不得污染全局 dispatcher。不得只因设置了代理就改用兼容实现。代理与直连并发、取消和出错时都需验证凭据、错误和用量隔离。

## 10. Error 语义

Adapter 必须优先从 response hook、HTTP response 和原始 cause 构造结构化 Failure。仅有字符串时可以作为最后兜底，但不能把所有 Provider 失败压成一个 message。

最低分类包括：

- authentication / permission；
- quota / payment；
- rate limit 与 retry metadata；
- provider 5xx；
- proxy connect / tunnel / DNS；
- network timeout / abort；
- context overflow；
- invalid request；
- truncated or malformed stream；
- unsupported capability。

无法保留 HTTP status、proxy cause 或 abort identity 的 route 不应替换现有可工作的实现。

## 11. ESM 与依赖体积

主产品使用托管 ESM Runtime，按需加载实际用到的服务商和协议。升级时检查公开导出、Node 版本、锁文件、补丁、启动与生产包依赖。当前版本与加载规则见[LLM Core Pi](agent-llm-core-pi.md)第 17 节。

## 12. 验收门禁

1. 精确版本 fresh install，并验证 package exports、Node engine 和 lock integrity。
2. OpenAI Completions、Responses、Anthropic 三条 route 在 Node 和 packaged Electron 中通过 smoke。
3. Golden cases 覆盖 text、reasoning/signature、交错 tool args、tool result、image input、abort 和跨 Provider replay。
4. usage 的 input/output/cache/reasoning/cost 不退化。
5. SDK retry 关闭，一次 PreparedCall 只产生一次 wire attempt。
6. 401、402、403、429、5xx、Retry-After、stream truncation、context overflow 和 proxy disconnect 保持结构化 Failure。
7. direct 与 proxied route 并发运行，代理不泄漏到其他 route。
8. Session、日志和 diagnostics 中不存在 secret。
9. route replacement 与 shutdown 遇到 in-flight stream 时，旧 registration 不接收新调用，disposer 会 drain 或协作取消 active lease，且不会提前释放 transport 资源。
10. snapshot append failure、checkpoint failure、pre-dispatch abort 和 abandoned PreparedCall 都释放 lease；stream success / error / abort 也恰好释放一次。

若 proxy、error 或 packaged runtime 任一门禁只能靠私有 API 通过，保留双 backend 并重开采用范围评审。

## 13. 兼容性验证与收尾

替换兼容路径之前逐协议保存对比样例，验证上面的门禁，覆盖图片与历史签名、路由替换、停止接新请求和完全注销。对每个未通过的环境或能力明确记录保留哪条实现路径。依赖私有 API 才能通过时，重新评审采用范围。
