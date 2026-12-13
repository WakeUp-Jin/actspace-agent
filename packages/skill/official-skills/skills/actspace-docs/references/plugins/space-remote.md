# 服务器 Space 工具（`space-remote`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

服务器上的 Space 成员用的消息、看板和发文件工具，经电脑执行

| 项 | 值 |
| --- | --- |
| 条目 id | `space-remote`（`patch.yml` 里 `target` 写这个） |
| 分组 | 工具 |
| 装载位置 | harness |
| 插件 id | `actspace.tool-space-remote` |
| 版本 | 0.1.0 |
| 源码 | `packages/server-agent/tool-space-remote`（包 `@actspace/tool-space-remote`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `context.source.space-remote`
- `tools.space.visitors`

## 依赖的服务

- `space.service`（必需）
- `session.runtime`（必需）
- `context.assembly`（必需）

## 注册的工具

没有。

## 谁依赖它

没有别的插件依赖它提供的服务。

## 改动何时生效

替换或停用这个插件：空闲后生效（没有对话在运行时原地替换）。原因：提供上下文来源。
