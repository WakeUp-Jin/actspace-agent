# 工具钩子（`tool-hooks`）

什么时候读：要在工具执行前后改参数、包住或替换工具体、修饰输出时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

源文件：`packages/harness-evolution/plugin-sdk/src/tool-hooks.ts`。从 `@actspace/plugin-sdk` 引入。

## 函数

### `onToolPreExecute`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/tool-hooks.ts`）。

工具参数通过 schema 校验之后、权限判定之前。返回 `{ args }` 可以换掉参数，新参数会重新校验。

```ts
function onToolPreExecute(ctx: CordisContext, listener: ToolHooks["tools/pre-execute"]): () => void
```

### `onToolExecute`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/tool-hooks.ts`）。

审批通过、工具体要执行时。`payload.execute` 是原来的入口，返回 `{ execute }` 可以包住或替换它。

```ts
function onToolExecute(ctx: CordisContext, listener: ToolHooks["tools/execute"]): () => void
```

### `onToolPostExecute`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/tool-hooks.ts`）。

工具体结束之后，修饰输出。`status` 和 `failure` 以工具体的为准，改了不生效。

```ts
function onToolPostExecute(ctx: CordisContext, listener: ToolHooks["tools/post-execute"]): () => void
```

## 类型

### `ToolArgumentsPatch`

来自 `@actspace/tool-runtime`（`packages/core/tool-runtime/src/hooks.ts`）。

`tools/pre-execute` 的结果。给了 `args` 就换掉参数；新参数重新过 schema 校验，再走权限和审批。

```ts
type ToolArgumentsPatch = { readonly args?: Readonly<Record<string, RuntimeJsonValue>> };
```

### `ToolExecutePatch`

来自 `@actspace/tool-runtime`（`packages/core/tool-runtime/src/hooks.ts`）。

`tools/execute` 的结果。给了 `execute` 就调用它，否则调用原来的入口。

```ts
type ToolExecutePatch = { readonly execute?: () => Promise<ToolBodyResult> };
```

### `ToolExecutePayload`

来自 `@actspace/tool-runtime`（`packages/core/tool-runtime/src/hooks.ts`）。

`tools/execute` 的 payload：`execute` 是工具体的执行入口，监听器可以包住它。

```ts
type ToolExecutePayload = { readonly context: ToolExecutionContext; readonly execute: () => Promise<ToolBodyResult> };
```

### `ToolHooks`

来自 `@actspace/tool-runtime`（`packages/core/tool-runtime/src/hooks.ts`）。

工具运行时的三个干预点。分发时带上 Agent 的 carrier，payload 里没有 `agent`。
监听器用 `onHook(ctx, 名字, 监听器)` 注册，payload 和返回值的类型从这里来。
`tools/post-execute` 在工具体结束后修饰输出：`status` 和 `failure` 以工具体的为准，监听器改了也不生效。

```ts
interface ToolHooks {
  /** @mode waterfall */
  "tools/pre-execute": WaterfallHook<ToolPreExecutePayload, ToolArgumentsPatch>;
  /** @mode waterfall */
  "tools/execute": WaterfallHook<ToolExecutePayload, ToolExecutePatch>;
  /** @mode waterfall */
  "tools/post-execute": WaterfallHook<ToolBodyResult, ToolBodyResult>;
}
```

### `ToolPreExecutePayload`

来自 `@actspace/tool-runtime`（`packages/core/tool-runtime/src/hooks.ts`）。

`tools/pre-execute` 的 payload：参数已按工具的 schema 物化。

```ts
type ToolPreExecutePayload = {
  readonly callId: string;
  readonly name: string;
  readonly args: Readonly<Record<string, RuntimeJsonValue>>;
  readonly definitionDigest: string;
};
```
