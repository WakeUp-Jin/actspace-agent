# 注册工具（`tools`）

什么时候读：要写一个让模型调用的工具，或者查 `definePlugin`、`defineTool`、`registerTool` 的签名时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

源文件：`packages/harness-evolution/plugin-sdk/src/tool.ts`。从 `@actspace/plugin-sdk` 引入。

配合的清单声明：清单的 `injects` 写 `tools.runtime`，`contributions.tools` 列出工具名。

## 函数

### `toolPermission`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/tool.ts`）。

把 `ToolPermissionInput` 变成运行时认识的权限契约。

```ts
function toolPermission(name: string, permission: ToolPermissionInput = "ask"): ToolPermissionContract
```

### `toolText`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/tool.ts`）。

文本形式的工具结果。`summary` 是给用户看的一行，缺省取文本的第一行。

```ts
function toolText(text: string, summary?: string): ToolBodyResult
```

### `toolError`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/tool.ts`）。

失败的工具结果：模型看到 `message`，用户看到失败。`code` 是你自己定的错误码，`retryable` 默认 false。

```ts
function toolError(code: string, message: string, options: { readonly retryable?: boolean } = {}): ToolBodyResult
```

### `defineTool`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/tool.ts`）。

工具的完整写法：只是给 `ToolInput` 加上类型检查，原样返回，再交给 `registerTool`。

```ts
function defineTool(input: ToolInput): ToolInput
```

### `definePlugin`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/tool.ts`）。

给插件入口加上类型检查，原样返回：`export const apply = definePlugin<Config>((ctx, config) => { ... })`。

```ts
function definePlugin<TConfig = unknown>(apply: PluginApply<TConfig>): PluginApply<TConfig>
```

### `registerTool`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/tool.ts`）。

给会话注册一个工具，插件停用时自动注销。要求插件的清单里 `injects` 了 `tools.runtime`。
没声明权限时每次调用都要确认；工具名重复、名字不合法时抛错，错误里写明哪个工具。

```ts
function registerTool(ctx: CordisContext, input: ToolInput): ToolRegistrationHandle
```

## 类

### `ToolRegistrationHandle`

来自 `@actspace/tool-runtime`（`packages/core/tool-runtime/src/registry.ts`）。

```ts
class ToolRegistrationHandle {
  constructor(
    readonly registration: CapturedToolRegistration,
    readonly unregister: () => void,
  );
  beginDrain(): void;
  dispose(timeoutMs?: number): Promise<void>;
}
```

## 类型

### `ToolBodyResult`

来自 `@actspace/tool-runtime`（`packages/core/tool-runtime/src/executor.ts`）。

```ts
type ToolBodyResult = {
  readonly status: "completed" | "failed";
  readonly modelOutput: readonly ToolModelOutputBlock[];
  readonly summary: string;
  readonly detail?: readonly ToolDetailBlock[];
  readonly artifacts?: readonly ToolArtifactRef[];
  readonly renderer?: ToolRendererCandidate;
  readonly failure?: Omit<ToolFailure, "phase">;
};
```

### `ToolDefinition`

来自 `@actspace/tool-runtime`（`packages/core/tool-runtime/src/definition.ts`）。

```ts
type ToolDefinition = {
  readonly abiVersion: 2;
  readonly pluginId: string;
  readonly name: string;
  readonly definitionVersion: number;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly effects: readonly ToolEffect[];
  readonly modes: readonly ToolMode[];
  readonly concurrency: ToolConcurrency;
  readonly sensitiveArgumentPaths: readonly string[];
  readonly resultSchemaVersion: number;
};
```

### `ToolEffect`

来自 `@actspace/tool-runtime`（`packages/core/tool-runtime/src/definition.ts`）。

```ts
type ToolEffect = {
  readonly capabilityId: string;
  readonly mode: "read" | "write" | "execute" | "use";
  readonly resourceScope: string | null;
};
```

### `ToolExecutionContext`

来自 `@actspace/tool-runtime`（`packages/core/tool-runtime/src/executor.ts`）。

```ts
type ToolExecutionContext = {
  readonly pluginId: string;
  readonly name: string;
  readonly callId: string;
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly contextGeneration?: number;
  readonly permissionMode?: PermissionMode;
  /** Read again before dispatch, after approval or reconnect. */
  readonly remoteHandViewer?: () => { kind: "ordinary" } | { kind: "coordinator"; spaceId: string } | { kind: "none" };
  readonly currentPermissionMode?: () => PermissionMode;
  readonly reviewHand?: (review: HandReview) => Promise<HandApproval>;
  readonly admittedResources?: readonly ToolResource[];
  readonly agentRunId: string;
  readonly turnId: string;
  readonly stepId: string;
  readonly signal: AbortSignal;
  readonly capabilities: ToolCapabilitySet;
  readonly reportProgress: (update: ToolProgressUpdate) => void;
  /** Nested management approvals use the same Run budget pause as normal tool approvals. */
  readonly requestApproval?: ApprovalBroker["requestApproval"];
  readonly notifyAgent?: (content: RuntimeJsonValue) => Promise<void>;
  /** false in subagent Sessions: the tool must finish in the foreground instead of moving to the background. */
  readonly backgroundAllowed?: boolean;
  readonly createArtifact: (input: { readonly bytes: Uint8Array; readonly mediaType: string }) => Promise<ToolArtifactRef>;
  readonly defer: (finalizer: () => Promise<void>) => void;
};
```

### `ToolMode`

来自 `@actspace/tool-runtime`（`packages/core/tool-runtime/src/definition.ts`）。

Agent modes a tool declares itself visible in; a mode it leaves out never sees it (fail closed).

```ts
type ToolMode = RuntimeAgentMode;
```

### `ToolPermissionContract`

来自 `@actspace/tool-runtime`（`packages/core/tool-runtime/src/permission/types.ts`）。

```ts
type ToolPermissionContract = {
  readonly grantAudience?: GrantAudience;
  extractResources(
    args: Readonly<Record<string, RuntimeJsonValue>>,
    context: ResourceExtractionContext,
  ): readonly ToolResource[] | Promise<readonly ToolResource[]>;
  evaluate(
    args: Readonly<Record<string, RuntimeJsonValue>>,
    resources: readonly ToolResource[],
    context: ToolPermissionContext,
  ): ToolPermissionDecision | Promise<ToolPermissionDecision>;
  suggestGrants?(
    args: Readonly<Record<string, RuntimeJsonValue>>,
    resources: readonly ToolResource[],
    context: ToolPermissionContext,
  ): readonly ToolGrantSuggestion[] | Promise<readonly ToolGrantSuggestion[]>;
};
```

### `ToolArguments`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/tool.ts`）。

工具参数：已经按 `inputSchema` 校验过。

```ts
type ToolArguments = Readonly<Record<string, RuntimeJsonValue>>;
```

### `ToolPermissionInput`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/tool.ts`）。

工具的权限。
- `"ask"`（默认）：每次调用都向用户确认，确认不能记成长期授权。没声明权限的自写工具就是这样。
- `"allow"`：每次调用都放行。只用于不碰文件、进程和网络的纯计算工具。
- 对象：自己的 `ToolPermissionContract`，和内置工具一样提取资源再判定。

```ts
type ToolPermissionInput = "ask" | "allow" | ToolPermissionContract;
```

### `ToolInput`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/tool.ts`）。

```ts
type ToolInput = {
  /** 工具所属的插件 id，必须以 `custom.` 开头：自写插件包里写 `custom.<包名>`。 */
  readonly pluginId: string;
  /** 模型调用时用的名字，只能是字母、数字、下划线和短横线。 */
  readonly name: string;
  readonly description: string;
  /** 参数的 JSON Schema。 */
  readonly inputSchema: JsonSchema;
  /** 工具体。返回字符串等于一段文本输出；要失败、带产物或带细节时返回 `ToolBodyResult`。 */
  readonly execute: (args: ToolArguments, context: ToolExecutionContext) => Promise<ToolBodyResult | string> | ToolBodyResult | string;
  /** 工具会用到的 Host 能力，默认没有。 */
  readonly effects?: readonly ToolEffect[];
  /** 在哪些模式里可见，默认只有 `agent`。 */
  readonly modes?: readonly ToolMode[];
  /** 默认 `exclusive`：同一批调用里独占执行。 */
  readonly concurrency?: ToolConcurrency;
  /** 参数里要在记录中遮住的字段路径，例如 `/token`。 */
  readonly sensitiveArgumentPaths?: readonly string[];
  /** 工具定义的版本标签，默认 1；只用于展示和记录，不决定修改何时生效。 */
  readonly definitionVersion?: number;
  readonly permission?: ToolPermissionInput;
  /** 返回 false 时对模型隐藏这个工具；同步、O(1)。 */
  readonly visible?: () => boolean;
};
```

### `PluginApply`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/tool.ts`）。

插件入口 `apply(ctx, config)` 的类型。

```ts
type PluginApply<TConfig = unknown> = (ctx: CordisContext, config: TConfig) => void | Promise<void>;
```
