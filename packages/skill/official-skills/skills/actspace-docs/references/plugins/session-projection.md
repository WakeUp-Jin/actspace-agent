# 会话视图（`session-projection`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

把日志整理成界面和 Agent 能读的状态

| 项 | 值 |
| --- | --- |
| 条目 id | `session-projection`（`patch.yml` 里 `target` 写这个） |
| 分组 | Host |
| 装载位置 | host |
| 插件 id | `actspace.session.projection` |
| 版本 | 0.1.0 |
| 源码 | `packages/session/session-projection`（包 `@actspace/session-projection`） |
| 作用范围 | global |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `session.projection`

## 依赖的服务

没有。

## 注册的工具

没有。

## 谁依赖它

- [`session-runtime`](session-runtime.md)：`session.projection`（必需）
- [`todo-projection`](todo-projection.md)：`session.projection`（必需）
- [`agent-runtime`](agent-runtime.md)：`session.projection`（必需）

## 改动何时生效

替换或停用这个插件：重启应用后生效。原因：Host 插件，重启应用后加载。
