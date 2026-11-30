# Loop 钩子（`loop-hooks`）

什么时候读：要在 Agent 的一个 Step 前后、请求发出前、请求失败后、一轮结束前介入时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

源文件：`packages/harness-evolution/plugin-sdk/src/loop-hooks.ts`。从 `@actspace/plugin-sdk` 引入。

## 函数

### `onAgentPreStep`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/loop-hooks.ts`）。

一个 Step 记下 `step/start` 之前。返回的字段写进 `step/start` 的 `metadata`。

```ts
function onAgentPreStep(ctx: CordisContext, listener: AgentLoopHooks["agent/pre-step"]): () => void
```

### `onAgentRequest`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/loop-hooks.ts`）。

上下文组装好、请求还没准备时。返回 `{ messages, tools, routeId, model }` 里的任意几项来改这次请求。

```ts
function onAgentRequest(ctx: CordisContext, listener: AgentLoopHooks["agent/request"]): () => void
```

### `onLlmStream`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/loop-hooks.ts`）。

请求准备好、还没发给 Provider 时。不调用 `next()` 而直接返回自己的流，Provider 就不会被调用。

```ts
function onLlmStream(ctx: CordisContext, listener: AgentLoopHooks["llm/stream"]): () => void
```

### `onAgentRequestError`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/loop-hooks.ts`）。

一次请求失败之后、决定要不要重试之前。返回 `{ kind: "abort" }` 或 `{ kind: "retry", delayMs }`。

```ts
function onAgentRequestError(ctx: CordisContext, listener: AgentLoopHooks["agent/request-error"]): () => void
```

### `onTurnStopping`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/loop-hooks.ts`）。

一轮即将结束时。Loop 不读返回值：返回 null、false、undefined 以外的值只会让后面的监听器不再被调用。

```ts
function onTurnStopping(ctx: CordisContext, listener: AgentLoopHooks["agent/turn-stopping"]): () => void
```

## 类型

### `AgentLoopHooks`

来自 `@actspace/agent-loop`（`packages/core/agent-loop/src/hooks.ts`）。

Loop 的五个干预点。监听器用 `onHook(ctx, 名字, 监听器)` 注册，payload 和返回值的类型从这里来。
监听器抛错时：`llm/stream` 按这次请求失败处理，其余四个让这一轮失败。

```ts
interface AgentLoopHooks {
  /** @mode waterfall */
  "agent/pre-step": WaterfallHook<AgentPreStepPayload, AgentStepMetadata>;
  /** @mode waterfall */
  "agent/request": WaterfallHook<AgentRequestPayload, AgentRequestPlan>;
  /** @mode waterfall */
  "llm/stream": WaterfallHook<LlmStreamPayload, AsyncIterable<LlmStreamEvent>>;
  /** @mode waterfall */
  "agent/request-error": WaterfallHook<AgentRequestErrorPayload, AgentRequestRecovery | undefined>;
  /** @mode serial */
  "agent/turn-stopping": SerialHook<AgentTurnStoppingPayload>;
}
```

### `AgentPreStepPayload`

来自 `@actspace/agent-loop`（`packages/core/agent-loop/src/hooks.ts`）。

`agent/pre-step` 的 payload：一个 Step 记下 `step/start` 之前。

```ts
type AgentPreStepPayload = {
  readonly agent: AgentSubject;
  readonly agentRunId: string;
  readonly turnId: string;
  readonly stepId: string;
  /** 这一轮里的第几步，从 1 开始。 */
  readonly stepIndex: number;
  readonly mode: RuntimeAgentMode;
};
```

### `AgentRequestErrorPayload`

来自 `@actspace/agent-loop`（`packages/core/agent-loop/src/hooks.ts`）。

`agent/request-error` 的 payload：一次请求失败之后、决定要不要重试之前。

```ts
type AgentRequestErrorPayload = {
  readonly agent: AgentSubject;
  readonly requestId: string;
  readonly turnId: string;
  readonly stepId: string;
  /** 失败的是第几次请求，从 1 开始。 */
  readonly attempt: number;
  readonly failure: LlmFailure;
};
```

### `AgentRequestPayload`

来自 `@actspace/agent-loop`（`packages/core/agent-loop/src/hooks.ts`）。

`agent/request` 的 payload：上下文已经组装好，请求还没准备。重试和首次请求都经过这里，`attempt` 从 1 开始。

```ts
type AgentRequestPayload = {
  readonly agent: AgentSubject;
  readonly requestId: string;
  readonly turnId: string;
  readonly stepId: string;
  readonly routeId: string;
  readonly model: string;
  readonly attempt: number;
  readonly messages: readonly LlmMessage[];
  readonly tools: readonly LlmToolDefinition[];
};
```

### `AgentRequestPlan`

来自 `@actspace/agent-loop`（`packages/core/agent-loop/src/hooks.ts`）。

`agent/request` 的结果，没给的字段沿用 payload 里的值。
`messages` 和 `tools` 每次请求都采纳；`routeId` 和 `model` 只有一个 Step 的首次请求采纳，重试沿用首次定下的。
换了路由或模型时 system 消息按新模型重新组装，`messages` 里只留非 system 的部分。步数用到上限的最后一步不给工具，`tools` 不生效。

```ts
type AgentRequestPlan = {
  readonly routeId?: string;
  readonly model?: string;
  readonly messages?: readonly LlmMessage[];
  readonly tools?: readonly LlmToolDefinition[];
};
```

### `AgentRequestRecovery`

来自 `@actspace/agent-loop`（`packages/core/agent-loop/src/hooks.ts`）。

`agent/request-error` 的结果。`abort`：不再重试。`retry` 带 `delayMs`：等这么久之后重试，不看重试策略。
`retry` 不带 `delayMs` 或返回 `undefined`：由重试策略决定。
这次请求已经中止，或者已经流出过内容时不会重试，返回什么都一样。

```ts
type AgentRequestRecovery = { readonly kind: "abort" } | { readonly kind: "retry"; readonly delayMs?: number };
```

### `AgentStepMetadata`

来自 `@actspace/agent-loop`（`packages/core/agent-loop/src/hooks.ts`）。

`agent/pre-step` 的结果，原样写进 `step/start` 的 `metadata`。内置行为返回 payload 里 `agent` 以外的字段。

```ts
type AgentStepMetadata = Readonly<Record<string, RuntimeJsonValue>>;
```

### `AgentTurnStoppingPayload`

来自 `@actspace/agent-loop`（`packages/core/agent-loop/src/hooks.ts`）。

`agent/turn-stopping` 的 payload：一轮即将记下 `turn/end`。
Loop 不读监听器的返回值：返回 null、false、undefined 以外的值只会让后面的监听器不再被调用，这一轮照常结束。

```ts
type AgentTurnStoppingPayload = {
  readonly agent: AgentSubject;
  readonly agentRunId: string;
  readonly turnId: string;
  readonly reason: "completed" | "step-limit";
  /** 这一轮走了几步。 */
  readonly stepCount: number;
};
```

### `LlmStreamPayload`

来自 `@actspace/agent-loop`（`packages/core/agent-loop/src/hooks.ts`）。

`llm/stream` 的 payload：请求已经准备好，还没发给 Provider。
内置行为把请求发给 Provider；监听器不调用 `next()`、直接返回自己的流时 Provider 不会被调用。

```ts
type LlmStreamPayload = {
  readonly agent: AgentSubject;
  readonly requestId: string;
  readonly turnId: string;
  readonly stepId: string;
  readonly request: ResolvedLlmRequest;
  /** 这一轮的取消信号。 */
  readonly signal: AbortSignal;
};
```
