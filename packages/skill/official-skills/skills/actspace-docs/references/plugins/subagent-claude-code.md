# Claude Code（`subagent-claude-code`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

用本机 Claude Code 跑子任务，用它自己的权限，不经审批和沙箱

| 项 | 值 |
| --- | --- |
| 条目 id | `subagent-claude-code`（`patch.yml` 里 `target` 写这个） |
| 分组 | 工具 |
| 装载位置 | harness |
| 插件 id | `actspace.subagent-claude-code` |
| 版本 | 0.1.0 |
| 源码 | `packages/subagent/subagent-claude-code`（包 `@actspace/subagent-claude-code`） |
| 作用范围 | session |
| 默认开启 | 否 |
| 用户可停用 | 是 |

## 提供的服务

- `tools.subagent-claude-code`

## 依赖的服务

- `tools.runtime`（必需）
- `agent.registry`（必需）
- `actspace.host.subagents`（必需）

## 需要的 Host 能力

- `process`（必需）

## 注册的工具

- `agent_claude_code`

## 谁依赖它

没有别的插件依赖它提供的服务。

## 改动何时生效

替换或停用这个插件：下一步生效（原地替换）。原因：工具插件，原地替换。
