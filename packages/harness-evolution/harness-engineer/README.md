# Harness engineer

Harness 工程师和「Harness 自进化」页背后的 Host 服务：按设置定时启动 Harness 工程师（一个带标记的主会话）、提供它的输入源和提示词，并把修改的列表、决定、历史、设置和环境检查合成 `harness.evolution` 服务。设计见 `docs/design-docs/自进化的方案设计/` 的 V2-01、V2-03。

目前是骨架：`harness.evolution` 服务接口已定，方法都抛「未实现」，调度、输入源、提示词和服务实现在后面的包里做。

## 做什么

- 提供全局服务 `harness.evolution`：`overview`、`listEdits`、`getEdit`、`decide`、`retry`、`abandon`、`history`、`runNow`、`stop`、`lastRunSession`、`getSettings`、`setSettings`、`checkEnvironment`、`subscribe`。接口和全部入参、返回类型在 `@actspace/shared` 的 `harness-evolution.ts`；本包的 `./types` 只建服务键 `HARNESS_EVOLUTION_SERVICE`。
- 设置读写用 `@actspace/harness-repo` 的 `readEvolutionSettings`、`updateEvolutionSettings`。

## 入口与测试

- `src/plugin.ts`（占位服务）、`src/types.ts`（服务键）。
- 测试在 `src/test/`：`pnpm --filter @actspace/harness-engineer test`。
