---
description: "Space：Agent 名册、多个 Agent 协作的空间、共享看板，以及只给 Space 里的会话用的工具。"
kind: "package-group"
---

# space

多智能体协作的后端。名册管 Agent 本身，Space 管一群 Agent 怎么一起干活，看板记任务和通知，`tool-space` 把这些交给模型用。设计在[多智能体协作](../../docs/design-docs/多智能体协作/README.md)；已实现（见[后端 history](../../docs/histories/2026-12/20261205-0600-space-v1-backend.md)），界面和 IPC 在桌面端（[前端 history](../../docs/histories/2026-12/20261204-2000-space-v1-frontend.md)）。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `roster` | 服务 | 全局 | 开 | Agent 名册：`agent.json` 存取、局部 Agent 随 Space 或会话删除、会话到 Agent 的对照表；提供 `space.roster` |
| `space-board` | 服务 | 全局 | 开 | 每个 Space 的看板：任务、通知、权限检查、通知摘要；提供 `space.board` |
| `space` | 服务 | 全局 | 开 | 本机与远程成员、调用收据和结果通知、消息投递、归档删除、库文件列表；提供 `space.service`，inject 名册和看板 |
| `tool-space` | 工具 | 全局+会话 | 开 | 为带 `space` 文件头的会话提供 `tools.space`，包括[协调 Agent 加成员和派活](tool-space/README.md#协调-agent-加成员和派活)、消息、看板、订阅工具与角色提示。另有全局插件 `space-entrance`，把消息、看板、交付登记成本机入口的方法 |

## 存在哪、谁调用

| 包 | 数据存在哪 | 谁调用 |
| --- | --- | --- |
| `roster` | `<主目录>/agents/<agentId>/agent.json`；会话到 Agent 的对照表只在内存，启动时从会话摘要建 | `space`（建局部 Agent、成员）、`plugin-manager`（长新 Agent）、`harness-engineer`、Host RPC `sessions.create`、`session-transcript`（读自己的记录） |
| `space-board` | `<主目录>/spaces/<spaceId>/board.jsonl`（只追加） | `space`（结果通知里列未完成任务）、`tool-space` 的看板工具和通知补充 |
| `space` | `<主目录>/spaces/<spaceId>/space.json`、`AGENTS.md`（Space 指令）、`messages.jsonl`（只存预览和索引）、`library/`；订阅相关的文件由 `subscription` 写在同一目录下 | `tool-space` 的消息和成员工具、`subscription`（`deliver` 外部事件）、`agent-service` 的只读准入视图、`core/runtime` 启动层（调 `start()`） |
| `tool-space` | 不存数据 | 每个 harness 的工具注册表和上下文来源，每次请求按会话的 `space` 文件头和角色过滤 |

## 包之间怎么连

- 服务 id 和接口（`RosterService`、`SpaceService`、`SpaceBoardService`）在 `util/shared` 的 `space/`，浏览器和第二版的 Host 协议也用同一份类型；提供方的取用键（`serviceKey`）在各自包的 `service-keys.ts`。
- `space` inject `roster` 和 `space-board`；`roster`、`space-board` 互不依赖；`im/subscription` 依赖 `space`，反过来 `space` 不依赖订阅（订阅经 `space.service` 的 `deliver` 投递外部事件）。
- `tool-space` 在 Harness 里运行，不依赖前三个包：它用 `serviceView` 声明用到的成员，`core/runtime` 的 `service-views.ts` 核对真实服务满足这些视图。三个 Host 服务在 `DEFAULT_HARNESS_SHARED_SERVICES` 里转进 Harness，所以它们不能 inject `agent.runtime`（要用 Agent 运行时时在调用处 `getService` 取）。
- 追加存储用 [`util/append-store`](../util/README.md) 的 `AppendOnlyJsonl`；主目录路径用 `homePath(dataRoot, "agents" | "spaces", ...)`。

远程成员按[服务边界 V2-04](../../docs/design-docs/架构优化/服务边界-V2-04-Space成员和审批.md)通过连接服务调用。执行端保管日志，所属 Space 按绑定处理回程工具和结果。

## 入口与测试

- 各包 `src/plugin.ts`（`apply`、`inject`）、`src/service.ts`（服务实现）、`src/texts.ts`（给模型的文字，登记到 `context.texts`）。每个包自己的 README 写各自的行为和边界。
- 测试：`pnpm --filter "./packages/space/*" test`。

## 怎么扩展

在对应的包里改实现，接口不动；要加接口成员，先改 `util/shared/src/space/` 并同步 `core/runtime/src/startup/service-views.ts` 的对照行。`tool-space` 加工具时，用 `planFor(sessionId)`（`gate.ts`）把关：没有 `space` 文件头的会话不能看到、也不能调用这些工具。通用步骤见[总地图](../README.md)。
