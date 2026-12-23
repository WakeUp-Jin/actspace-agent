# LLM 请求配置冻结与 Retry Lease

模型选择需要稳定，调用资源则要按次归还。以主循环同一步重试为例，第一次准备时确定路由注册项、模型和选项，后续尝试从它们派生。期间用户更换连接，正在重试的这一步仍沿用原绑定。

## 每次尝试都有自己的租约

[主循环](../../../packages/core/agent-loop/src/loop.ts)为每次尝试创建新的 `requestId`，可重新组装消息和工具。[LlmService](../../../packages/llm/llm-service/src/service.ts) 在异步准备前取得租约。每个 `PreparedLlmCall` 只允许派发一次，准备后未派发要显式释放，派发后的流结束会归还租约。退避期间不持有这份租约。

## 容易引起配置漂移的写法

```ts
// 容易产生漂移：每次 attempt 都重新读取设置
async function dispatchWithRetry(input) {
  return adapter.dispatch(await resolveCurrentSettings(input));
}
```

## 主循环的重试准备

```ts
const retry = await service.prepareCapturedAsync(
  origin.registration,
  { ...origin.request, requestId, messages, tools },
  step.signal,
  origin.preparedAdapterCall,
)
```

`origin` 指向第一次准备好的调用。服务优先让适配器通过 `forAttempt` 派生新调用，缺少该方法时可用原注册项重新准备。派发条件、释放路径和退避取消见[主循环与适配器](../../design-docs/agent-plugin-runtime/agent-llm-core-pi.md)第 13 节。

## 核心要点

- lease 表示“这次调用仍可使用哪一代资源”，不是全局锁。
- 通用调用可按凭据引用在派发时解析。独立 Host 的连接表绑定 Key 和地址，主循环重试沿用该绑定。辅助请求有自己的策略。
- 已捕获的注册项在 draining 时仍可取得重试租约，释放到 disposed 后就会失败。Harness 的 Run 租约另算。
- adapter 的公共契约只暴露 ActSpace DTO，不把第三方 SDK 类型扩散到 service、Session 或 Host 边界。

## 常见陷阱

1. 在 `await` 之后才取得 lease，资源可能已经被替换，导致 prepared call 指向失效 generation。
2. retry 重新调用模型选择器，把设置变化误当成同一请求的重试。
3. 为了避免旧资源泄漏，直接禁止 draining registration；这会让合法的已开始请求无法完成。
4. 把 credential 一起永久复制进配置快照，既扩大秘密暴露面，也阻止同一连接安全轮换 key。

## 自检问题

1. 用户在首次请求返回 429 前切换模型，重试应该发送哪个 model，为什么？
2. 哪些字段必须在 prepare 固定，哪些字段可以在 dispatch 时解析？
3. registration replacement 后，为什么 retry lease 可以允许 draining，而新请求不能？

对应变更记录：`docs/histories/2026-09/20260922-1256-llm-core-pi-plan.md`。
