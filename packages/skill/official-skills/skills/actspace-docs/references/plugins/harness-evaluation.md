# Harness 评估（`harness-evaluation`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

用 Harbor 对比当前版本和候选版本

| 项 | 值 |
| --- | --- |
| 条目 id | `harness-evaluation`（`patch.yml` 里 `target` 写这个） |
| 分组 | Host |
| 装载位置 | host |
| 插件 id | `actspace.harness-evaluation` |
| 版本 | 0.1.0 |
| 源码 | `packages/harness-evolution/harness-evaluation`（包 `@actspace/harness-evaluation`） |
| 作用范围 | global |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `harness.evaluation`

## 依赖的服务

- `context.texts`（必需）
- `llm.service`（必需）
- `actspace.host.session`（必需）
- `actspace.host.model-connection`（可选）
- `actspace.host.evaluation-credentials`（可选）
- `session.storage`（可选）
- `space.roster`（可选）

## 注册的工具

没有。

## 谁依赖它

没有别的插件依赖它提供的服务。

## 改动何时生效

替换或停用这个插件：重启应用后生效。原因：Host 插件，重启应用后加载。
