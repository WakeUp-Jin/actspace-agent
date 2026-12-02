# 统计读取（`stats-read-model`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

用量、Harness 统计和上下文历史的可丢弃读取模型

| 项 | 值 |
| --- | --- |
| 条目 id | `stats-read-model`（`patch.yml` 里 `target` 写这个） |
| 分组 | Host |
| 装载位置 | host |
| 插件 id | `actspace.stats-read-model` |
| 版本 | 0.1.0 |
| 源码 | `packages/stats/stats-read-model`（包 `@actspace/stats-read-model`） |
| 作用范围 | global |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `stats.read-model`

## 依赖的服务

- `actspace.host.session`（必需）
- `session.runtime`（必需）

## 注册的工具

没有。

## 谁依赖它

- [`agent-runtime`](agent-runtime.md)：`stats.read-model`（必需）
- [`stats-query`](stats-query.md)：`stats.read-model`（必需）

## 改动何时生效

替换或停用这个插件：重启应用后生效。原因：Host 插件，重启应用后加载。
