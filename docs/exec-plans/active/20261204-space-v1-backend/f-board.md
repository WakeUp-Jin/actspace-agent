# F 看板和订阅工具（分工计划，Codex high，批 4）

设计：[V1-05](../../../design-docs/多智能体协作/agent-space-V1-05-共享看板.md)（全篇）、[V1-06](../../../design-docs/多智能体协作/agent-space-V1-06-订阅.md) 第 8、10 节。

## 做什么

1. **看板服务**（`packages/space/space-board`，V1-05 第 2、3、6 节）：
   - 每个 Space 一份 `board.jsonl`（A1 的追加存储）；当前状态在内存里折叠；同一个 Space 的写入排队。
   - 任务（T1…）和通知（N1…）两种条目；字段照 V1-05 第 2 节。
   - 权限照 V1-05 第 3 节的表，由服务检查，不满足时返回写明原因的错误。
   - 当前有效通知的文字（没撤回的、最新 20 条）和一个版本号，只在变化时重算。
   - 每次变化发事件（接口清单第 3 节 `board-changed`）。
2. **工具**（`packages/space/tool-space`）：
   - `board_read`、`board_update`（改任务状态和进展、发通知、撤回通知）。
   - `assign_task`（协调 Agent）：记一条任务，再经 Space 服务发消息给对方（带任务编号和具体要求）；消息没送到时把这条任务取消，工具返回错误（V1-05 第 4 节）。
   - `reply_external`（协调 Agent）：调订阅模块的回复方法，返回发送状态。
   - `propose_subscription`（协调 Agent）：调订阅模块存提议，发 `subscription-proposed` 事件。
   - 工具说明草稿放 `texts.ts`，I 统一改。
3. **通知带进对话**（V1-05 第 5 节）：Space 里的每条会话在每次请求前比较版本号，变了才把当前有效通知作为补充上下文追加；压缩后重新挂上（照 `context-background-tasks`）。只比较内存里的版本号，不读文件。
4. **结果通知里的未完成任务**：把 E 留的调用点接上看板服务。
5. **Agent 读自己记录的工具**（D1 留下）：在 `tool-space` 的 harness 插件里注册 `AGENT_HISTORY_TOOL`，执行器用 `createAgentHistoryExecutor(transcriptService)`（`@actspace/session-transcript` 导出），transcript 服务经 serviceView 取 Host 共享服务。只在有 `ownerAgentId` 的会话里注册，包括不在 Space 里的 Agent 直聊（`gate.ts` 对这一个工具按 `ownerAgentId` 放开，其余 Space 工具仍只看 `space` 文件头）；底座会话不加。

写法照现有代码：追加存储和折叠照 `SelectionStore`；补充上下文照 `context-background-tasks`。

## 能改的文件

- `packages/space/space-board/**`、`packages/space/tool-space/**`。
- `packages/space/space/**` 里只接结果通知的看板调用点（改动写进报告）。

## 不做

- 空闲 Agent 自己领任务、用户直接加任务（K2、K7）。

## 验证

```sh
pnpm --filter @actspace/space-board test
pnpm --filter @actspace/tool-space test
pnpm --filter @actspace/space test
pnpm check:hot-path-reads
pnpm check:scale-tests
```

要新加的测试：
- V1-05 第 3 节权限表每一格一个用例（能的通过，不能的得到写明原因的错误）。
- `assign_task`：消息送到时任务「已派」、对方信箱有一封；送不到时任务被取消、工具报错。
- 通知变化后下一次请求追加新的一份；不变时什么都不加；压缩后重新挂上；第 21 条通知不进输入但 `board_read` 读得到。
- 尾部写了一半的 `board.jsonl` 重启后被截掉，其余条目都在。
- `reply_external`：允许回复关着时返回写明原因的错误。

## 批 3 之后补充（主会话）

- E 已在 `tool-space/src/context.ts` 做了按 scope 的上下文来源（角色系统段 + Space 补充，按请求过滤工具）。看板通知的补充上下文接进这同一个来源，不另建一套；工具也登记在同一个 harness 注册表里，按 Space、角色过滤（看 `tool-space/README.md`）。
- E 的 Space 服务已调用 `board.openTasksOf`（骨架返回空），F 实现它即可，第 4 条可能只剩测试。
- 批 3 加了 Space 会话只读准入（`agent-service/src/admission.ts`，Space 提供）。看板写入工具在已归档 Space 里也要拒绝。
- 收尾前对自己改的文件跑 `npx biome format --write <路径>`。
