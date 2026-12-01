# plugin-sdk

自写插件取用 Host 能力的唯一入口，`@actspace/plugin-sdk`。它是库，不是插件，不在默认组合里。自写插件包里的 `plugin.ts` 只从这里引入 Host 的能力，不直接引内部包。

它只转发 Host 已有的类型和服务，不新增 Host 能力。包在共享模块名单里（`scripts/generate-shared-modules.mjs` 的额外名单），所以插件副本构建时不会把它打进产物，运行时用的是 Host 进程里的那一份；`@actspace/runtime` 因此依赖它，构建后 `dist/plugin-types/` 里有它的类型声明。

## 六类能力

| 文件 | 能力 | 导出 |
| --- | --- | --- |
| `src/tool.ts` | 注册工具 | `definePlugin`、`defineTool`、`registerTool`、`toolText`、`toolError`、`toolPermission` |
| `src/tool-hooks.ts` | 工具运行时的三个干预点 | `onToolPreExecute`、`onToolExecute`、`onToolPostExecute` |
| `src/loop-hooks.ts` | Loop 的五个干预点 | `onAgentPreStep`、`onAgentRequest`、`onLlmStream`、`onAgentRequestError`、`onTurnStopping` |
| `src/notifications.ts` | 通知事件 | `onNotification`、`notify` |
| `src/context-source.ts` | 上下文来源 | `provideContextSource` |
| `src/services.ts` | 服务的提供与取用 | `defineService`、`provideService`、`getService`、`requireService` |

- 工具没声明权限时，`registerTool` 让每次调用都向用户确认，确认不能记成长期授权；只有纯计算工具才写 `permission: "allow"`。
- 钩子和通知的监听器在插件停用时自动撤掉；`registerTool`、`provideContextSource` 注册的东西也随插件一起撤销。
- 通知监听器出错只记日志，不影响发出事件的一方。
- 插件清单要写对应的 `injects`（`tools.runtime`、`context.assembly` 等）和 `contributions.services`（`context.source.<kind>` 等）；SDK 不替清单声明。

函数签名和类型参考见 `official-skills` 的 `actspace-docs/references/api/`，由 `pnpm generate:actspace-docs` 从本包的类型声明生成。

测试：`pnpm --filter @actspace/plugin-sdk test`。测试用真实的 Cordis 根、工具运行时和上下文组装服务，经和插件一样的挂载路径验证每类能力。
