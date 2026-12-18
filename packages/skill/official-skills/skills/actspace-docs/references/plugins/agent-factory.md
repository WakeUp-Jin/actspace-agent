# Agent 循环（`agent-factory`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

每一轮调用模型和工具的主循环

| 项 | 值 |
| --- | --- |
| 条目 id | `agent-factory`（`patch.yml` 里 `target` 写这个） |
| 分组 | 内核 |
| 装载位置 | harness |
| 插件 id | `actspace.agent-factory` |
| 版本 | 0.1.0 |
| 源码 | `packages/core/runtime`（包 `@actspace/runtime`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `actspace.agent.factory`
- `agent.run-factory`
- `actspace.host-readable-files`
- `external-engine.availability`

## 依赖的服务

- `actspace.host.agent`（必需）
- `agent.registry`（必需）
- `session.runtime`（必需）
- `llm.service`（必需）
- `tools.runtime`（必需）
- `prompt.runtime`（必需）
- `context.texts`（必需）
- `context.engine`（必需）
- `context.assembly`（必需）
- `actspace.host.process`（可选）

## 注册的工具

没有。

## 谁依赖它

- [`plugin-manager`](plugin-manager.md)：`actspace.host-readable-files`（必需）

## 改动何时生效

替换或停用这个插件：空闲后生效（没有对话在运行时原地替换）。原因：内核插件。
