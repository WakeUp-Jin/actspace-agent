# Harness evaluation

评估一个被动修改：当前版本和候选版本跑同一批题，对比后判定通过、变差、未评估或评估不到。题目和执行由 Harbor 负责，容器里跑的是命令行版本。设计见 `docs/design-docs/自进化的方案设计/V2-02-评估-用Harbor对比两个版本.md`。

目前是骨架：`harness.evaluation` 服务接口已定，方法都抛「未实现」，评估本身由后面的包实现。

## 做什么

- 提供全局服务 `harness.evaluation`：`evaluate(request, signal)`、`checkEnvironment()`、`adoptBaseline({ editName, version })`。接口、请求和结果类型在 `@actspace/shared` 的 `harness-evaluation.ts`；本包的 `./types` 只建服务键 `HARNESS_EVALUATION_SERVICE` 和 Host 端口键 `MODEL_CONNECTION_PORT`。
- 可选 inject `actspace.host.model-connection`：桌面端和独立 Host 各提供一份，评估用它取默认模型的连接，没有时 `evaluate` 返回 `not-evaluated`（`no-model`）。
- 设置（评估位置、每题次数、数据集）用 `@actspace/harness-repo` 的 `readEvolutionSettings` 读；目录在 `<dataRoot>/harness/evolution/` 下的 `eval/`、`baselines/`、`tasks/`。

## 入口与测试

- `src/plugin.ts`（占位服务）、`src/types.ts`（服务键）。
- 测试在 `src/test/`：`pnpm --filter @actspace/harness-evaluation test`。
