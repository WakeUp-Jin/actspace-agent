# S 会话归属（分工计划，Codex xhigh，批 1）

设计：[V1-02](../../../design-docs/多智能体协作/agent-space-V1-02-Agent与名册.md) 第 4 节，[V1-03](../../../design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md) 第 3 节，[接口与界面清单](../../../design-docs/多智能体协作/front-space-V1-接口与界面清单.md) 第 2 节「对现有接口的扩展」。调查：research/r6（全篇，每一处都带了文件:行号）。

## 做什么

会话能记下「属于哪个 Agent」和「属于哪个 Space、什么角色」，读得出来，列表能按它过滤。字段名按 README 共同契约第 2、3、4 条。

1. **可变记录 `session/agent-set`**：内容 `{ ownerAgentId: string | null }`。照 `session/workspace-set` 做：事件类型、codec 登记、写入方法、投影成会话上的只读 `ownerAgentId`（照 `durable-session.ts` 的 `workspaceRoot`）。加进回退保留的设置类型（`rewind-cut.ts` 的 `SETTING_TYPES`，否则回退会丢归属）。统计库的投影（`usage-catalog-projection.ts`）也加。
   - **先交字段**：投影字段 `ownerAgentId` 一加好就写进 `tmp/reports/space-s-notes.md` 告诉主会话（A2 要接），然后继续。
2. **文件头可选字段 `space`**：`{ spaceId, role: "coordinator" | "worker" }`，照 `harnessEngineer` 的整条路径：类型、严格校验、创建参数、读取侧（r6 第 1 节列的每一处，包括容易漏的 `query-reader-worker.ts` 和 `session-storage` 的手挑字段）。不升 `FORMAT_VERSION`。
3. **新建会话的入参**：多两个可选项 `agentId`、`space`。`agentId` 写成第一条 `session/agent-set`，`space` 写进文件头。本包不检查 Agent 是否存在、是否全局（D1 在服务层检查）。
4. **会话摘要和列表**：摘要和列表项多 `ownerAgentId`、`space`。三层列表过滤（r6 第 4 节：SQL 分页、内存分页、桌面列表）都把带 `space` 的会话排除出普通列表，照 `harnessEngineer` 的排除方式。另加一个按 Space 列会话、按 Agent 列会话的查询（Space 服务和「Agent 读自己的记录」要用），放在会话控制器或统计读取模型里，以现有分页写法为准。
5. **统计库**：`session_catalog` 加两列（`owner_agent_id`、`space_id`），照 `addSideChatColumn` 补列，不升 `user_version`，旧会话为 NULL。
6. **其他排除 `harnessEngineer` 的地方**（r6 第 4 节最后一段：`harness-engineer/sources.ts`、`session-transcript/history.ts`、`plugin.ts`、`replay-session.ts`）：本包**不改**，在报告里逐个写明「Space 会话是否该排除」的建议，交给 D1、D2。

写法照现有代码：可变记录照 `session/workspace-set`；文件头字段照 `harnessEngineer`；补列照 `addSideChatColumn`。

## 能改的文件

- `packages/session/session-journal/src/**`（header、core-events、core-codecs 等）。
- `packages/core/runtime/src/application.ts`（第 181 行附近只能看，A2 加注释；其余归本包）、`packages/core/runtime/src/session/**`（`session-controller.ts`、`durable-session.ts`、`rewind-cut.ts` 等，路径以 r6 为准）。
- 统计库：`usage-catalog-projection.ts`、`usage-read-model*.ts`、`query-reader-worker.ts`（以 r6 为准）。
- `packages/session/session-storage/src/index.ts`、`packages/util/shared/src/session-list-page.ts`、`packages/host/agent-host/src/rpc.ts`。
- `apps/desktop/src/main/runtime-v2/projection.ts`、`apps/desktop/src/main/ipc/fixed-renderer-ipc.ts`、`apps/desktop/src/main/remote-hosts/desktop-adapter.ts`（只做过滤和字段透传，不加新 IPC）。
- 上面这些文件的测试。

## 不做

- 名册检查（D1）、按归属取 harness（A2）、Space 服务（E）。
- 新的 IPC 接口。

## 验证

```sh
pnpm --filter @actspace/session-journal test
pnpm --filter @actspace/runtime test
pnpm --filter @actspace/stats-read-model test
pnpm --filter @actspace/desktop test
pnpm check:core-events
pnpm check:hot-path-reads
```

要新加的测试：
- 写 `session/agent-set` 后投影出 `ownerAgentId`；改两次取最后一次；写 `null` 回到底座。
- 回退到更早的位置后归属还在。
- 新建会话带 `agentId`、`space`，重开后读得出来；带未知键的 `space` 被严格校验拒绝。
- 带 `space` 的会话不出现在普通列表（三层各一个测试），按 Space 列会话能查到。
- 旧会话（没有新列）读出来 `ownerAgentId`、`space` 为空，不需要重建统计库。
