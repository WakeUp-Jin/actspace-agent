---
description: "子智能体：把任务交给一个临时的子会话，做完就结束；默认同步，也可以后台跑（登记进后台任务）；也可以交给本机的 Codex / Claude Code。管理器在 Host，工具定义在 Harness。"
kind: "package-group"
---

# subagent

子智能体是主会话派出的临时子会话（`agent_id` 就是子会话 id），只跑一次，结束即关闭。管理器（`SubagentManager`）在 Host，工具定义在每个会话的 Harness 里，两者通过 `actspace.host.subagents` 端口相连；后台子智能体登记进[后台任务](../background-tasks/README.md)登记表。

行为规则（工具、预设与权限、模型、留痕与通知、fork、外部子智能体、生命周期）只写在[子智能体运行规范](../../docs/design-docs/collaboration/agent-subagent-runtime.md)；模型可见的英文只在 `subagent/src/messages.ts`。这里只写包怎么分、怎么连。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `subagent` | 接口 | 不在默认组合 | — | `SubagentManager`、child Session、预设、模型可见文字、四个工具和外部工具的注册函数、外部后端接口（`ExternalSubagentBackend`）；由运行时创建、`tool-subagent` 注册工具 |
| `tool-subagent` | 工具 | 会话 | 开 | `agent`、`agent_fork`、`send_message`、`list_subagent_models` 四个工具的插件；提供 `tools.subagents` |
| `subagent-codex` | 工具 | 会话 | 关 | `agent_codex`：把任务交给本机的 Codex（经 `engine-driver`）；提供 `tools.subagent-codex`（含可用性）；在“插件”页只有开关，没有设置 |
| `subagent-claude-code` | 工具 | 会话 | 关 | `agent_claude_code`：把任务交给本机的 Claude Code（经 `engine-driver`）；提供 `tools.subagent-claude-code`；在“插件”页只有开关，没有设置 |

## 包之间怎么连

- `core/runtime` 的 `agent-runtime` 创建 `SubagentManager`（子会话的运行租约来自 `harnesses.acquireForScope`，循环来自 `agent-factory` 的 `createSubagentLoop`），并把后台任务登记表传给它；启动时（`runtime/src/startup/boot.ts`）以 Host 端口 `actspace.host.subagents` 暴露给 Harness。打开会话时登记表先 `reconcile`，管理器再 `recoverLost`；退出时先关登记表，再关管理器。
- `tool-subagent` inject `tools.runtime`、`agent.registry`、`actspace.host.subagents`：用 `subagent` 的 `registerSubagentTools` 把四个工具注册到工具运行时；卸载时撤销注册。
- `subagent-codex`、`subagent-claude-code` inject 同样三项：启动时用 `engine-driver` 的 `detectEngine` 找命令，找到才用 `registerExternalSubagentTool` 注册工具，调用走端口的 `spawnExternal`。在桌面端选择或恢复引擎路径时，已启用的插件重新检测并更新工具注册，卸载时停止监听。没有单独的插件设置：权限跟所在会话，模型用名册里同一个 Agent 的 `engineModel`。
- 外部记录不在 Host 可读目录里：`agent-factory` 的文件可读判断额外放行引擎记录文件，精确到文件，来自 `engine-runner` 的内存登记表（`canReadEngineRecord`：会话自己、同一 Space 的成员、派出任务的主会话）。
- 外部子智能体开 `role: "engine"` 的子会话，由 `agent-factory` 的 `createSubagentLoop` 交给 `engine-runner` 的 `createEngineChildLoop`；审批卡挂在派任务的主会话上。
- 状态折叠（`foldSubagentTree`）和事件词汇在 `@actspace/shared/runtime-v2`；运行中的后台子智能体由 `context/context-background-tasks` 写进主会话上下文。
- `subagent` 依赖 `agent-loop`、`scope`、`agent`（收件箱）、`background-tasks`（登记表）、`session-journal`、`session-persistence`（创建子会话）、`tool-runtime`。

## 入口与测试

- `subagent/src/manager.ts`、`tools.ts`、`messages.ts`、`child-session.ts`、`preset.ts`、`fork-boundary.ts`、`external.ts`；`tool-subagent/src/plugin.ts`；`subagent-codex/src/plugin.ts`、`subagent-claude-code/src/plugin.ts`。包 README 见 [subagent](subagent/README.md)。
- 测试在各包 `src/test/`：`pnpm --filter @actspace/subagent test`、`pnpm --filter @actspace/tool-subagent test`、`pnpm --filter @actspace/subagent-codex test`、`pnpm --filter @actspace/subagent-claude-code test`（后两个只测可用性和装配；真实 CLI 的用例在 `engine-driver` 里，默认跳过）。fork 的缓存比对在 `scripts/test/host-subagent-fork-cache-process.test.mjs`。

## 怎么扩展

新增一种预设：在 `subagent/src/preset.ts` 加工具集，在 `@actspace/shared/runtime-v2` 的 `SUBAGENT_PRESETS` 登记，再把 `agent` 工具的 `agent_preset` 枚举、`messages.ts` 里的说明文字和运行规范「能力与权限」的预设表一起改。通用步骤见[总地图](../README.md)。
