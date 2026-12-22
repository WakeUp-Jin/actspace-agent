# 工具运行时（`tools-runtime`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

注册工具、执行并记录结果

| 项 | 值 |
| --- | --- |
| 条目 id | `tools-runtime`（`patch.yml` 里 `target` 写这个） |
| 分组 | 内核 |
| 装载位置 | harness |
| 插件 id | `actspace.tools.runtime` |
| 版本 | 0.1.0 |
| 源码 | `packages/core/tool-runtime`（包 `@actspace/tool-runtime`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `tools.runtime`
- `tools.runtime.types`
- `actspace.host-writable-roots`

## 依赖的服务

- `context.texts`（必需）
- `tools.approval`（必需）
- `actspace.host.tool-policy`（可选）

## 注册的工具

没有。

## 谁依赖它

- [`filesystem-read`](filesystem-read.md)：`tools.runtime`（必需）
- [`filesystem-search`](filesystem-search.md)：`tools.runtime`（必需）
- [`filesystem-write`](filesystem-write.md)：`tools.runtime`（必需）
- [`web-tools`](web-tools.md)：`tools.runtime`（必需）
- [`deep-search`](deep-search.md)：`tools.runtime`（必需）
- [`remote-hand`](remote-hand.md)：`tools.runtime`（必需）
- [`image-generation`](image-generation.md)：`tools.runtime`（必需）
- [`shell-tools`](shell-tools.md)：`tools.runtime`（必需）
- [`pwsh-tools`](pwsh-tools.md)：`tools.runtime`（必需）
- [`image-inspection`](image-inspection.md)：`tools.runtime`（必需）
- [`document`](document.md)：`tools.runtime`（必需）
- [`todo-tools`](todo-tools.md)：`tools.runtime`（必需）
- [`browser-tools`](browser-tools.md)：`tools.runtime`（必需）
- [`computer-use`](computer-use.md)：`tools.runtime`（必需）
- [`background-tasks`](background-tasks.md)：`tools.runtime`（必需）
- [`subagent-tools`](subagent-tools.md)：`tools.runtime`（必需）
- [`subagent-codex`](subagent-codex.md)：`tools.runtime`（必需）
- [`subagent-claude-code`](subagent-claude-code.md)：`tools.runtime`（必需）
- [`stats-query`](stats-query.md)：`tools.runtime`（必需）
- [`plugin-manager`](plugin-manager.md)：`tools.runtime`（必需）、`actspace.host-writable-roots`（必需）
- [`space-tools`](space-tools.md)：`tools.runtime`（必需）
- [`agent-factory`](agent-factory.md)：`tools.runtime`（必需）

## 改动何时生效

替换或停用这个插件：空闲后生效（没有对话在运行时原地替换）。原因：内核插件。
