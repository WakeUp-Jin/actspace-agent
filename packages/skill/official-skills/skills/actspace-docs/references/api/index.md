# 插件 SDK 参考（`@actspace/plugin-sdk`）

什么时候读：要查 SDK 里某个函数、类型的签名，或者想知道一个名字来自哪个包时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

SDK 是自写插件取用 Host 能力的入口：`plugin.ts` 只从 `@actspace/plugin-sdk` 引入，不直接引内部包。它只转发 Host 已有的类型和服务。六类能力各一页：

| 页 | 能力 | 导出 |
| --- | --- | --- |
| [`tools.md`](tools.md) | 注册工具 | `toolPermission`、`toolText`、`toolError`、`defineTool`、`definePlugin`、`registerTool`、`ToolBodyResult`、`ToolDefinition`、`ToolEffect`、`ToolExecutionContext`、`ToolMode`、`ToolPermissionContract`、`ToolRegistrationHandle`、`ToolArguments`、`ToolPermissionInput`、`ToolInput`、`PluginApply` |
| [`tool-hooks.md`](tool-hooks.md) | 工具钩子 | `onToolPreExecute`、`onToolExecute`、`onToolPostExecute`、`ToolArgumentsPatch`、`ToolExecutePatch`、`ToolExecutePayload`、`ToolHooks`、`ToolPreExecutePayload` |
| [`loop-hooks.md`](loop-hooks.md) | Loop 钩子 | `onAgentPreStep`、`onAgentRequest`、`onLlmStream`、`onAgentRequestError`、`onTurnStopping`、`AgentLoopHooks`、`AgentPreStepPayload`、`AgentRequestErrorPayload`、`AgentRequestPayload`、`AgentRequestPlan`、`AgentRequestRecovery`、`AgentStepMetadata`、`AgentTurnStoppingPayload`、`LlmStreamPayload` |
| [`notifications.md`](notifications.md) | 通知事件 | `onNotification`、`notify`、`AgentNotification`、`NotificationListener` |
| [`context-source.md`](context-source.md) | 上下文来源 | `provideContextSource`、`Context`、`ContextAgentRole`、`ContextSourceInput` |
| [`services.md`](services.md) | 服务 | `getService`、`provideService`、`requireService`、`CordisContext`、`ServiceKey`、`defineService` |
