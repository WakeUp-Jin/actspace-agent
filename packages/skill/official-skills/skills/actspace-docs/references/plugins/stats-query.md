# Harness 指标查询（`stats-query`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

让 Agent 查询与统计页一致的 Harness 指标

| 项 | 值 |
| --- | --- |
| 条目 id | `stats-query`（`patch.yml` 里 `target` 写这个） |
| 分组 | 工具 |
| 装载位置 | harness |
| 插件 id | `actspace.stats-query` |
| 版本 | 0.1.0 |
| 源码 | `packages/stats/stats-read-model`（包 `@actspace/stats-read-model`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

没有。

## 依赖的服务

- `tools.runtime`（必需）
- `stats.read-model`（必需）

## 注册的工具

- `harness_stats`

## 谁依赖它

没有别的插件依赖它提供的服务。

## 改动何时生效

替换或停用这个插件：下一步生效（原地替换）。原因：工具插件，原地替换。
