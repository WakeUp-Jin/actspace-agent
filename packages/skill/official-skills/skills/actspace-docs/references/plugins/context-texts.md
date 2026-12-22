# 文本登记表（`context-texts`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

管理发给模型的文本条目，每套 harness 一份

| 项 | 值 |
| --- | --- |
| 条目 id | `context-texts`（`patch.yml` 里 `target` 写这个） |
| 分组 | 内核 |
| 装载位置 | host + harness |
| 插件 id | `actspace.context-texts` |
| 版本 | 0.1.0 |
| 源码 | `packages/context/context-texts`（包 `@actspace/context-texts`） |
| 作用范围 | global |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `context.texts`

## 依赖的服务

- `actspace.host.context-texts`（必需）

## 注册的工具

没有。

## 谁依赖它

- [`local-entrance`](local-entrance.md)：`context.texts`（必需）
- [`space-board`](space-board.md)：`context.texts`（必需）
- [`space`](space.md)：`context.texts`（必需）
- [`space-entrance`](space-entrance.md)：`context.texts`（必需）
- [`agent-runtime`](agent-runtime.md)：`context.texts`（必需）
- [`english-learning`](english-learning.md)：`context.texts`（必需）
- [`side-chat`](side-chat.md)：`context.texts`（必需）
- [`session-transcript`](session-transcript.md)：`context.texts`（必需）
- [`harness-evaluation`](harness-evaluation.md)：`context.texts`（必需）
- [`harness-engineer`](harness-engineer.md)：`context.texts`（必需）
- [`harness-engineer-prompt`](harness-engineer-prompt.md)：`context.texts`（必需）
- [`subscription`](subscription.md)：`context.texts`（必需）
- [`auto-review`](auto-review.md)：`context.texts`（必需）
- [`tools-runtime`](tools-runtime.md)：`context.texts`（必需）
- [`context-files`](context-files.md)：`context.texts`（必需）
- [`context-engine`](context-engine.md)：`context.texts`（必需）
- [`prompt-runtime`](prompt-runtime.md)：`context.texts`（必需）
- [`context-rules`](context-rules.md)：`context.texts`（必需）
- [`context-skills`](context-skills.md)：`context.texts`（必需）
- [`context-runtime`](context-runtime.md)：`context.texts`（必需）
- [`context-background-tasks`](context-background-tasks.md)：`context.texts`（必需）
- [`context-disclosure`](context-disclosure.md)：`context.texts`（必需）
- [`compaction-runtime`](compaction-runtime.md)：`context.texts`（必需）
- [`filesystem-read`](filesystem-read.md)：`context.texts`（必需）
- [`deep-search`](deep-search.md)：`context.texts`（必需）
- [`shell-tools`](shell-tools.md)：`context.texts`（必需）
- [`image-inspection`](image-inspection.md)：`context.texts`（必需）
- [`document`](document.md)：`context.texts`（必需）
- [`computer-use`](computer-use.md)：`context.texts`（必需）
- [`background-tasks`](background-tasks.md)：`context.texts`（必需）
- [`subagent-tools`](subagent-tools.md)：`context.texts`（必需）
- [`plugin-manager`](plugin-manager.md)：`context.texts`（必需）
- [`space-tools`](space-tools.md)：`context.texts`（必需）
- [`agent-factory`](agent-factory.md)：`context.texts`（必需）

## 改动何时生效

替换或停用这个插件：空闲后生效（没有对话在运行时原地替换）。原因：内核插件。
