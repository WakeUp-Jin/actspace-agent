# Space（`space`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

多个 Agent 协作的空间：成员、消息投递、归档和删除

| 项 | 值 |
| --- | --- |
| 条目 id | `space`（`patch.yml` 里 `target` 写这个） |
| 分组 | Host |
| 装载位置 | host |
| 插件 id | `actspace.space` |
| 版本 | 0.1.0 |
| 源码 | `packages/space/space`（包 `@actspace/space`） |
| 作用范围 | global |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `space.service`

## 依赖的服务

- `space.roster`（必需）
- `space.board`（必需）
- `actspace.host.session`（必需）
- `session.runtime`（必需）
- `context.texts`（必需）

## 注册的工具

没有。

## 谁依赖它

- [`space-entrance`](space-entrance.md)：`space.service`（必需）
- [`agent-runtime`](agent-runtime.md)：`space.service`（必需）
- [`subscription`](subscription.md)：`space.service`（必需）
- [`space-tools`](space-tools.md)：`space.service`（必需）
- [`space-remote`](space-remote.md)：`space.service`（必需）

## 改动何时生效

替换或停用这个插件：重启应用后生效。原因：Host 插件，重启应用后加载。
