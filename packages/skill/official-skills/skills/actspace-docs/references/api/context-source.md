# 上下文来源（`context-source`）

什么时候读：要每次请求往模型的上下文里补一段文字时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

源文件：`packages/harness-evolution/plugin-sdk/src/context-source.ts`。从 `@actspace/plugin-sdk` 引入。

配合的清单声明：清单的 `injects` 写 `context.assembly`，`contributions.services` 写 `context.source.<kind>`。

## 函数

### `provideContextSource`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/context-source.ts`）。

登记一个上下文来源，插件停用时自动撤销。这个来源每次请求补进一段文字。

```ts
function provideContextSource(ctx: CordisContext, input: ContextSourceInput): void
```

## 类型

### `Context`

来自 `@actspace/context-engine`（`packages/context/context-engine/src/types.ts`）。

The current state view of a managed Context. The engine owns the long-lived
instance and publishes detached frozen views for assembly and projection.
Conversation is the existing Session projection.

```ts
type Context = {
  readonly request: ContextRequest;
  readonly content: {
    readonly system: SystemContext;
    readonly conversation: SessionSurfaceView;
    readonly supplements: readonly ContextSupplement[];
    readonly tools: readonly (LlmToolDefinition & { readonly provenance?: RuntimeJsonValue })[];
  };
  readonly status: ContextStatus;
};
```

### `ContextAgentRole`

来自 `@actspace/context-assembly`（`packages/context/context-assembly/src/plugin.ts`）。

```ts
type ContextAgentRole = "main" | "subagent" | "fork";
```

### `ContextSourceInput`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/context-source.ts`）。

```ts
type ContextSourceInput = {
  /** 这个来源的名字，同一个 Harness 里不能重复。清单要在 `contributions.services` 里声明 `context.source.<kind>`。 */
  readonly kind: string;
  /** 来源的归属，写插件的 id（例如 `custom.my-bundle.notes`）。 */
  readonly owner: string;
  /** 哪些 Agent 会收到，缺省是主 Agent、子智能体和 fork 都收到。 */
  readonly roles?: readonly ContextAgentRole[];
  /** 在别的来源之间的先后，数字小的先写，默认 100。 */
  readonly order?: number;
  /**
   * 这一次请求要补进上下文的文字；返回 `undefined` 表示这次什么都不补。
   * 引擎对没变的文字去重，压缩之后会重新挂上，所以每次都返回当前的完整内容即可。
   */
  readonly supplement: (context: Context) => string | undefined;
};
```
