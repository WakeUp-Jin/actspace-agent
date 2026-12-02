# 上下文引擎（`context-engine`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

组装每一轮发给模型的上下文

| 项 | 值 |
| --- | --- |
| 条目 id | `context-engine`（`patch.yml` 里 `target` 写这个） |
| 分组 | 内核 |
| 装载位置 | harness |
| 插件 id | `actspace.context` |
| 版本 | 0.1.0 |
| 源码 | `packages/context/context-engine`（包 `@actspace/context-engine`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `context.engine`

## 依赖的服务

- `context.texts`（必需）
- `session.journal`（必需）

## 注册的工具

没有。

## 登记的事件类型

- `plugin/actspace.context/supplement`
- `plugin/actspace.context/state`

## 谁依赖它

- [`context-disclosure`](context-disclosure.md)：`context.engine`（必需）
- [`compaction-runtime`](compaction-runtime.md)：`context.engine`（必需）
- [`agent-factory`](agent-factory.md)：`context.engine`（必需）

## 改动何时生效

替换或停用这个插件：空闲后生效（没有对话在运行时原地替换）。原因：内核插件。
