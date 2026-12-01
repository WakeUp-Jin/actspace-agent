# 通知事件（`notifications`）

什么时候读：要观察 `tools/result`、`agent/status` 这类事件，或者发出自己的通知时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

源文件：`packages/harness-evolution/plugin-sdk/src/notifications.ts`。从 `@actspace/plugin-sdk` 引入。

## 函数

### `onNotification`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/notifications.ts`）。

观察通知事件，例如 `tools/result`、`agent/status`、`agent/error`、`session/event`、`llm/chunk`。
监听器出错或返回被拒绝的 Promise 时只记一条日志，不影响发出事件的一方，也不影响别的监听器。
返回注销函数；插件停用时监听器也会自动撤掉。

```ts
function onNotification(ctx: CordisContext, type: AgentNotification | (string & {}), listener: NotificationListener): () => void
```

### `notify`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/notifications.ts`）。

发出一个通知事件。同步返回，观察者各自处理自己的异步工作。

```ts
function notify(ctx: CordisContext, type: AgentNotification | (string & {}), payload: Record<string, unknown>): void
```

## 类型

### `AgentNotification`

来自 `@actspace/cordis-adapter`（`packages/composition/cordis-adapter/src/event-contract.ts`）。

```ts
type AgentNotification = "agent/tasks-updated" | "agent/session-start" | "agent/status" | "agent/error" | "tools/result" | "session/event" | "llm/chunk";
```

### `NotificationListener`

来自 `@actspace/plugin-sdk`（`packages/harness-evolution/plugin-sdk/src/notifications.ts`）。

监听器收到事件的 payload。通知只用来观察，监听器的返回值被忽略。

```ts
type NotificationListener = (payload: Record<string, unknown>) => unknown;
```
