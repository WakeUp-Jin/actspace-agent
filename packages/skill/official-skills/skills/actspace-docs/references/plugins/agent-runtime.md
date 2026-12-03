# Agent 运行时（`agent-runtime`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

为每个会话挂载 Harness 并运行

| 项 | 值 |
| --- | --- |
| 条目 id | `agent-runtime`（`patch.yml` 里 `target` 写这个） |
| 分组 | Host |
| 装载位置 | host |
| 插件 id | `actspace.agent-runtime` |
| 版本 | 0.1.0 |
| 源码 | `packages/core/runtime`（包 `@actspace/runtime`） |
| 作用范围 | global |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `agent.runtime`
- `agent.service`
- `harness.control`

## 依赖的服务

- `actspace.host.llm`（必需）
- `actspace.host.prompt`（必需）
- `actspace.host.agent`（必需）
- `actspace.host.subagents`（必需）
- `actspace.host.background-tasks`（必需）
- `actspace.host.sandbox`（必需）
- `actspace.host.models`（必需）
- `actspace.host.session`（必需）
- `agent.registry`（必需）
- `context.texts`（必需）
- `actspace.host.context-texts`（必需）
- `session.runtime`（必需）
- `space.roster`（必需）
- `space.service`（必需）
- `space.board`（必需）
- `stats.read-model`（必需）
- `llm.auxiliary-requests`（必需）
- `session.journal`（必需）
- `session.projection`（必需）
- `actspace.host.tools.web-tools`（必需）
- `actspace.host.tools.image-generation`（必需）
- `actspace.host.tools.image-inspection`（必需）

## 注册的工具

没有。

## 谁依赖它

- [`hand-service`](hand-service.md)：`agent.runtime`（必需）
- [`headless-runner`](headless-runner.md)：`agent.runtime`（必需）
- [`agent-host`](agent-host.md)：`agent.runtime`（必需）
- [`desktop-app`](desktop-app.md)：`agent.runtime`（必需）
- [`harness-engineer`](harness-engineer.md)：`agent.runtime`（必需）

## 改动何时生效

替换或停用这个插件：重启应用后生效。原因：Host 插件，重启应用后加载。
