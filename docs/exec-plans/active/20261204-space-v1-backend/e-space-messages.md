# E Space 和消息（分工计划，Codex xhigh，批 3）

设计：[V1-03](../../../design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md)（全篇）、[V1-04](../../../design-docs/多智能体协作/agent-space-V1-04-消息.md)（全篇）、[接口与界面清单](../../../design-docs/多智能体协作/front-space-V1-接口与界面清单.md) 第 2–4 节。调查：research/r5 第 4 节、r8 第 2 节。

## 做什么

在 A1 建好的骨架里实现 Space 服务（`packages/space/space`）和 Space 插件（`packages/space/tool-space`）的消息部分。看板工具和订阅的两个工具在 F 做。

1. **Space 服务**（V1-03 第 2、5–8 节）：
   - `space.json` 存 Space 和成员（经 `homePath`，带版本号、原子写）；库是 `library/` 目录。
   - create（名字、说明、工作目录、成员）：建协调 Agent 的会话（底座，文件头 `space: {spaceId, role: "coordinator"}`）；每个成员一条会话（`agentId` + `role: "worker"`，S 的新建入参）。Worker 的会话在 Space 的工作目录里工作，D2 规则按 V1-03（工作目录是 git 仓库时的处理照 V1-03 第 2 节）。
   - addMember（从名册拉全局的；或新建局部 Worker Agent：调 D1 的 create，scope 是这个 Space，不需要用户批准）、removeMember（全局的：会话留着只读；局部的：等于删除 Agent）。
   - update、archive（停住局部成员，不再叫醒）、restore、delete（删 Space 目录、局部 Agent 和它们的会话；全局成员的会话保留只读）。
   - 成员状态（接口清单第 4 节七种）由后端算好；变化时发事件（接口清单第 3 节）。高频的正文流不走这里。
   - 服务方法覆盖接口清单第 2 节 spaces 组（IPC 在前端计划接）。
2. **消息投递**（V1-04 第 3、6 节）：`deliver({spaceId, from, to: agentId[], kind, body})`：
   - 给每个收信人会话的信箱 `MainAgentInbox.enqueue({source: "agent_message", senderId, …})`，正文包成 `<agent_message from="…" role="…">`；然后 `wakeSession(sessionId, { resumePaused: true })`（C 提供）。
   - 叫醒前的 `prepare`：按会话的 `ownerAgentId` 从名册取模型并配置（C 的接口是 `wakeSession(sessionId, { resumePaused, prepare })`，`prepare` 每次调用时传入；重启扫描用 `wakePendingSessions(sessionIds)`）。
   - `messages.jsonl`（A1 的追加存储）记一行索引：谁发给谁、时间、开头几十个字、种类；不存正文。
   - 订阅模块的外部事件经 `deliver` 交给协调 Agent（README 共同契约第 6 条）；把 G 的假实现换成真的。
   - Space 已归档时拒绝投递，错误写明。
   - 外部事件的投递要幂等：订阅模块崩溃恢复时可能对同一事件再调一次 `deliver`，按 `(spaceId, event.id)` 返回同一个 receipt，不重复进信箱（G 的要求）。正文包装用订阅模块导出的 `formatExternalEvent`（`@actspace/subscription`），不自己再包一层。
3. **结果通知**（V1-04 第 5 节，Q6、Q7）：Worker 会话每一轮结束（做完、失败、到步数上限、被用户停止、被打断）给协调 Agent 投一条 `kind: "result"` 的消息：结局、最后一句回复的摘要、这个成员名下还没做完的看板任务（看板服务 F 才实现，本包先留接口调用点，看板服务未就绪时这一段为空）。用户直接对 Worker 说话触发的那一轮不通知（Q6）。等批准超过 10 分钟发一次「卡住」通知（Q7）。要找到运行结束的事件点：优先用现有的运行结束事件或钩子，不行就在报告里写明需要在哪里加，主会话在批次之间加。
4. **重启扫描**：Space 服务启动时，对未归档 Space 的成员会话调用 C 的重启扫描函数。被打断的那一轮不自动重跑，给协调 Agent 发「被打断」通知（Q5）。
5. **Space 插件的消息部分**（`tool-space`，V1-03 第 4 节）：只在带 `space` 文件头的会话里起作用。
   - 工具：`message_agents`（发给一个或几个成员，或协调 Agent）、`add_member`（协调 Agent）、`assign_task` 的消息部分留给 F、`suggest_keep`（协调 Agent 提议留下局部 Agent，发 `keep-suggested` 事件）。
   - 系统提示段：按角色给（照 `side-chat` 的 `registerMainSession`）；Space 信息（名字、说明、成员和状态）作为补充上下文，变了才追加（照 `context-background-tasks`）。
   - 工具说明和提示先写草稿放 `texts.ts`，I 统一改。
   - 权限：Worker 不能用 `add_member`、`suggest_keep`；服务返回写明原因的错误，不靠不给工具。

写法照现有代码：全局服务 + 会话侧工具 + 补充上下文照后台任务三件套（r8 第 2 节）；系统提示段照 `side-chat`；信箱照现有子智能体来信的 `agent_message` 用法。

## 能改的文件

- `packages/space/space/**`、`packages/space/tool-space/**`（除 `texts.ts` 的最终文字外）。
- `packages/im/subscription/**` 里只把假的 `deliver` 换成真的接线（改动写进报告）。
- `packages/core/agent-service/**` 只在加运行结束的通知点时改，改动写进报告。
- Space 服务拿到 `AgentService`（`wakeSession`、`wakePendingSessions`）和会话控制器（`createMainSession` 的 `ownership`、`listSessionsBySpace`）的接线：A1 说明 space 服务不能注入 `agent.runtime`（会成环），在调用处 `getService` 取；如需在 `packages/core/runtime/src/harness/agent-runtime-plugin.ts` 暴露方法，只加暴露的那几行，改动写进报告（D2 同批也改这个文件，改之前重新读、只做小块修改）。

不能改：D2 的全部文件（同批）。

## 不做

- 看板（F）；回复外部事件和提议订阅的工具（F）；界面接口。

## 验证

```sh
pnpm --filter @actspace/space test
pnpm --filter @actspace/tool-space test
pnpm --filter @actspace/subscription test
pnpm --filter @actspace/agent-service test
pnpm check:hot-path-reads
pnpm check:scale-tests
```

要新加的测试：
- 建 Space：协调和每个成员各一条会话，文件头和归属正确；普通会话列表里看不到它们。
- 发给一个冷的 Worker：会话被打开、配了它的模型、被叫醒、读到来信；`messages.jsonl` 多一行。
- 发给正在跑的 Worker：两步之间被插入，不另起一轮。
- 一轮结束的五种结局各发一条结果通知；用户直接说话的那一轮不发；等批准 10 分钟发一次（假时钟）。
- 归档后不叫醒、投递被拒；取回后恢复。删除时局部 Agent 和会话一起删，全局的会话留着。
- 没有 `space` 文件头的会话里，Space 插件不加工具、不加提示。
- Worker 调 `add_member` 得到写明原因的错误。
- 重启扫描：有来信的成员被叫醒；被打断的一轮不重跑、协调 Agent 收到通知。
