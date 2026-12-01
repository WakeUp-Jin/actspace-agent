# 会话日志（`session-journal`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

把会话里发生的事按类型记成日志

| 项 | 值 |
| --- | --- |
| 条目 id | `session-journal`（`patch.yml` 里 `target` 写这个） |
| 分组 | Host |
| 装载位置 | host |
| 插件 id | `actspace.session.journal` |
| 版本 | 0.1.0 |
| 源码 | `packages/session/session-journal`（包 `@actspace/session-journal`） |
| 作用范围 | global |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `session.journal`

## 依赖的服务

- `actspace.host.session.codecs`（必需）

## 需要的 Host 能力

- `filesystem.session`（必需）

## 注册的工具

没有。

## 登记的事件类型

- `plugin/actspace.session.journal/session-metadata`

## 谁依赖它

- [`session-persistence`](session-persistence.md)：`session.journal`（必需）
- [`session-jsonl`](session-jsonl.md)：`session.journal`（必需）
- [`session-runtime`](session-runtime.md)：`session.journal`（必需）
- [`agent-runtime`](agent-runtime.md)：`session.journal`（必需）
- [`context-engine`](context-engine.md)：`session.journal`（必需）

## 改动何时生效

替换或停用这个插件：重启应用后生效。原因：Host 插件，重启应用后加载。
