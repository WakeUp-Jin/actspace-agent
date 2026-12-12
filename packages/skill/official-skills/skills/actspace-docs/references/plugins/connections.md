# 服务连接（`connections`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

配对、远端会话、Space 成员和手

| 项 | 值 |
| --- | --- |
| 条目 id | `connections`（`patch.yml` 里 `target` 写这个） |
| 分组 | Host |
| 装载位置 | host |
| 插件 id | `actspace.connections` |
| 版本 | 0.1.0 |
| 源码 | `packages/connections/connections`（包 `@actspace/connections`） |
| 作用范围 | global |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `connections.service`
- `remote-runner.server-port`
- `space.server-port`
- `actspace.host.tools.remote-hand`

## 依赖的服务

- `actspace.host.methods`（必需）
- `actspace.host.connections`（必需）

## 注册的工具

没有。

## 谁依赖它

- [`remote-hand`](remote-hand.md)：`actspace.host.tools.remote-hand`（可选）

## 改动何时生效

替换或停用这个插件：重启应用后生效。原因：Host 插件，重启应用后加载。
