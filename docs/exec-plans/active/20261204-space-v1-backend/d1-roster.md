# D1 名册（分工计划，Codex xhigh，批 2）

设计：[V1-02](../../../design-docs/多智能体协作/agent-space-V1-02-Agent与名册.md) 第 2、6、7 节，[接口与界面清单](../../../design-docs/多智能体协作/front-space-V1-接口与界面清单.md) 第 2 节 agents 组。调查：research/r6 第 4 节最后一段、r8 第 2、3 节。

## 做什么

在 A1 建好的骨架 `packages/space/roster` 里实现 `RosterService`（接口以 A1 的类型为准）。

1. **存储**：每个 Agent 一个 `agents/<agentId>/agent.json`（经 `homePath`），带 `schemaVersion`，先写临时文件再改名。id 用 `agt_` 加随机串。启动时把目录读进内存，之后的读取查内存。
2. **方法**：list（只列全局的）、get、create（用户新建的全局 Agent）、update（名字、说明、头像、模型）、promote（局部变全局，记 `promotedAt`；所在 Space 已归档时拒绝，错误写明原因）、delete、按会话查 Agent、列出属于某个 Space 或某条会话的局部 Agent、Space 或会话删除时一起删掉局部 Agent。名册变化发一个全局事件（接口清单第 3 节最后一段）。
3. **新建会话带 `agentId` 的检查**：只接受全局的 Agent，否则报错。检查放在名册服务提供的一个方法里（例如 `assertCanOwnSession(agentId)`），由新建会话的调用方调用；调用方的接线写进报告，主会话在批次之间接。
4. **Agent 读自己的记录**（V1-02 第 7 节）：
   - 给模型的清单：属于这个 Agent 的最近 20 条会话（标题、时间、在哪个 Space），用 S 提供的按 Agent 列会话的查询。放进 `tool-space` 还是 `session-transcript`，以 V1-02 第 7 节为准；本包实现查询函数，挂到 `session-transcript` 的读取工具上。
   - 读权限：Agent 能读它名下的全部会话；底座会话照旧。`session-transcript` 的读取工具加「按 `ownerAgentId` 放开」的判断。
   - S 报告里列的「排除 `harnessEngineer` 的地方」中属于 `session-transcript` 的，按 S 的建议处理 Space 会话：`history.ts`、`plugin.ts` 不在底层排除 Space 会话，保留生成能力，由调用方先按 Agent 或 Space 过滤；清单带归属、Space 和角色。S 提供的查询：`listSessionsByAgent(agentId, { after?, limit? })`、`listSessionsBySpace(spaceId, …)`（在 `AgentApplication` 上），读归属用 snapshot 的 `ownerAgentId`。
5. **删除 Agent 时**：它名下的会话不删，归属保持（界面显示「已删除的 Agent」）；在报告里说明这样处理。

写法照现有代码：JSON 文件存取照 `approved-state.ts` 的原子写；服务插件照后台任务（r8 第 2 节）。

## 能改的文件

- `packages/space/roster/**`。
- `packages/session/session-transcript/**`（第 4 条）。

## 不做

- 自进化按 Agent（D2）；局部 Agent 的创建入口在 Space 里（E 调用本包的 create）。
- 界面接口。

## 验证

```sh
pnpm --filter @actspace/roster test
pnpm --filter @actspace/session-transcript test
pnpm check:home-layout
pnpm check:hot-path-reads
```

要新加的测试：
- 创建、改、删、重启后读回；写到一半崩溃（临时文件残留）不影响旧文件。
- list 只返回全局的；promote 后出现在 list；已归档 Space 的局部 Agent promote 被拒。
- `assertCanOwnSession`：局部、不存在、已删除的都拒绝，错误写明原因。
- 读权限：Agent 能读自己名下任一会话，读不到别的 Agent 的。
- 删除 Space 时它的局部 Agent 一起删除，全局的不动。
