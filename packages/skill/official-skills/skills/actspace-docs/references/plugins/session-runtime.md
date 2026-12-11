# 会话运行时（`session-runtime`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

新建、恢复和归档会话

| 项 | 值 |
| --- | --- |
| 条目 id | `session-runtime`（`patch.yml` 里 `target` 写这个） |
| 分组 | Host |
| 装载位置 | host |
| 插件 id | `actspace.session-runtime` |
| 版本 | 0.1.0 |
| 源码 | `packages/core/runtime`（包 `@actspace/runtime`） |
| 作用范围 | global |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `session.runtime`
- `llm.auxiliary-requests`

## 依赖的服务

- `actspace.host.session`（必需）
- `session.journal`（必需）
- `session.store`（必需）
- `session.projection`（必需）

## 注册的工具

没有。

## 谁依赖它

- [`session-checkpoint-policy`](session-checkpoint-policy.md)：`session.runtime`（必需）
- [`roster`](roster.md)：`session.runtime`（必需）
- [`space`](space.md)：`session.runtime`（必需）
- [`agent-runtime`](agent-runtime.md)：`session.runtime`（必需）、`llm.auxiliary-requests`（必需）
- [`hand-service`](hand-service.md)：`session.runtime`（必需）
- [`headless-runner`](headless-runner.md)：`session.runtime`（必需）
- [`agent-host`](agent-host.md)：`session.runtime`（必需）
- [`desktop-app`](desktop-app.md)：`session.runtime`（必需）、`llm.auxiliary-requests`（必需）
- [`english-learning`](english-learning.md)：`session.runtime`（必需）
- [`side-chat`](side-chat.md)：`session.runtime`（必需）
- [`session-transcript`](session-transcript.md)：`session.runtime`（必需）
- [`stats-read-model`](stats-read-model.md)：`session.runtime`（必需）
- [`harness-engineer`](harness-engineer.md)：`session.runtime`（必需）
- [`harness-engineer-prompt`](harness-engineer-prompt.md)：`session.runtime`（必需）
- [`auto-review`](auto-review.md)：`llm.auxiliary-requests`（必需）
- [`compaction-runtime`](compaction-runtime.md)：`llm.auxiliary-requests`（必需）
- [`image-inspection`](image-inspection.md)：`llm.auxiliary-requests`（必需）
- [`todo-tools`](todo-tools.md)：`session.runtime`（必需）
- [`space-tools`](space-tools.md)：`session.runtime`（必需）
- [`space-remote`](space-remote.md)：`session.runtime`（必需）
- [`agent-factory`](agent-factory.md)：`session.runtime`（必需）

## 改动何时生效

替换或停用这个插件：重启应用后生效。原因：Host 插件，重启应用后加载。
