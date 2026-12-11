# 上下文装配（`context-assembly`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

登记每个上下文来源，按 Agent 角色拼出每轮请求的上下文

| 项 | 值 |
| --- | --- |
| 条目 id | `context-assembly`（`patch.yml` 里 `target` 写这个） |
| 分组 | 内核 |
| 装载位置 | harness |
| 插件 id | `actspace.context-assembly` |
| 版本 | 0.1.0 |
| 源码 | `packages/context/context-assembly`（包 `@actspace/context-assembly`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `context.assembly`

## 依赖的服务

没有。

## 注册的工具

没有。

## 谁依赖它

- [`context-system`](context-system.md)：`context.assembly`（必需）
- [`context-rules`](context-rules.md)：`context.assembly`（必需）
- [`context-skills`](context-skills.md)：`context.assembly`（必需）
- [`context-runtime`](context-runtime.md)：`context.assembly`（必需）
- [`context-conversation`](context-conversation.md)：`context.assembly`（必需）
- [`context-tools`](context-tools.md)：`context.assembly`（必需）
- [`context-background-tasks`](context-background-tasks.md)：`context.assembly`（必需）
- [`context-disclosure`](context-disclosure.md)：`context.assembly`（必需）
- [`space-tools`](space-tools.md)：`context.assembly`（必需）
- [`space-remote`](space-remote.md)：`context.assembly`（必需）
- [`agent-factory`](agent-factory.md)：`context.assembly`（必需）

## 改动何时生效

替换或停用这个插件：空闲后生效（没有对话在运行时原地替换）。原因：内核插件。
