# Agent 名册

`space.roster` 是 Host 全局服务，维护 Agent 身份和「会话 → Agent」内存索引，不注入 `agent.runtime`，避免与 Harness 的共享服务形成依赖环。

- 每个身份保存在 `homePath(dataRoot, "agents", agentId, "agent.json")`，包含 `schemaVersion: 1`。启动只读取完整的 `agent.json`；临时文件不参与恢复。写入串行执行，临时文件写完再 rename；成功落盘后更新内存并发布变化。
- `list()` 默认只列全局 Agent；`list({scope: "all"})` 也列局部的。`listLocalAgents(roster, {space}|{session})` 查询某个来源的局部 Agent。
- 启动读取已有记录后，补齐两个固定的全局引擎 Agent：`agt_claude-code`（Claude Code）和 `agt_codex`（Codex），`origin: "builtin"`，分别带 `engine: "claude-code"` / `"codex"`。已有记录保持不变；只写身份目录的 `agent.json`，不创建 Harness 配置目录。引擎 Agent 的 `update` 只接受 `engineModel`（可选的 `model`、`effort` 字符串，空串按省略保存）；其他补丁及删除、提升返回 `BUILTIN_READONLY`。`list` / `detail.agent` 保留引擎字段，不在名册计算 CLI 是否可用。新引擎字段无效的磁盘记录跳过并报告错误，其他坏记录沿用启动失败行为。
- `promote` 保留 id 和配置位置，改为全局并记 `promotedAt`；Space 已归档、已删除或状态不可查询时拒绝提升。
- `delete` / `deleteLocal` 经 `harness-repo.removeAgentConfig` 删除并提交该 Agent 的仓库配置，再删除身份目录，保留共享包池、会话文件和既有会话归属；其他仓库改动保持原样。`ownerOf` 仍能返回已删除的 Agent id，`agentOfSession` 则返回 null。
- `assertCanOwnSession(roster, agentId)` 供普通会话创建入口调用，只接受存在的全局 Agent。Space 创建 Worker 会话使用自己的成员规则，不调用这个普通会话 guard。
- `previewDelete(agentId)` 给删除确认用：该 Agent 所在的 Space（`spacesOf`）和名下会话数（按 Agent 的会话索引分页数，不读会话正文）；Agent 不存在抛 NOT_FOUND，不改任何东西。
- `sessionsOf(agentId, {limit?, before?})` 经 S 的按 Agent 会话查询读取摘要。`before` 是最后一个会话 id，适配为 S 的 `after` 游标；默认最近 20 条，不读会话正文。`detail` 聚合身份、配置摘要、Space 成员关系和最近 20 条记录。
- `observe` 订阅名册变化，Host 插件同时发布 `space/roster-changed`；协议层按调用连接转发订阅变化。监听者抛错不会撤销已提交的写入。

`AgentRoster` 接受 `RosterOptions` 端口：按 Agent 列会话、读 Space 状态、列成员关系和 D2 的配置摘要。Host 插件使用 `session.runtime` 的现有查询，并在调用时查找 Space 服务。配置摘要在调用时从 `agent.runtime` 取 `pluginEdits().agentConfig(agentId)`（读该 Agent 在 harness 仓库里已批准的状态：启用的包 + 自己的上下文文件）；没有 `agent.runtime` 或读取失败时，`detail.config` 返回两个空清单（读取失败记一条错误日志）。

## 服务器 Agent

连接的服务器在名册里有一条记录：`id = agt_srv_<hostId>`、`origin: "server"`、`server: { hostId }`、`scope: "global"`、`avatar: 0`（固定的服务器图形，不参加头像补号）。`model` 为 null 是「手」，非 null 是「Agent」（只用来显示，真正的模型在服务器上）。没有配置目录。

`AgentRoster` 另实现 `ServerAgentRoster`，给服务端连接插件调（服务实例就是 `AgentRoster`，要转成这个接口）：`upsertServerAgent({hostId, name, model})`（没有就写，有就只改名字和模型，没变不写不推）、`renameServerAgent`、`setServerAgentModel`（角色变化）、`removeServerAgent`、`syncServerAgents(servers)`（启动补齐缺的；名册里有、列表里已没有的记录删掉并记日志，已有的不动）。普通的 `update` / `promote` / `delete` 对服务器 Agent 一律返回 `SERVER_READONLY`。磁盘上 `server` 字段不合法（和 id 对不上、origin 与 server 不同时存在）的记录跳过并记日志，不让名册起不来。

插件按需读取已打开会话的归属，监听 `session/created` 和 `session/agent-set` 增量维护。`ownerOf` 是 O(1) 的内存查询，不随会话日志长度增长。删除身份不清空这份索引。

```sh
pnpm --filter @actspace/roster test
pnpm --filter @actspace/roster typecheck
```

## 默认实例与可用状态

服务补齐固定的 `agt_main`，使用官方组合 `main`，禁止删除或改组合。模型与服务默认聊天模型共用同一绑定。名册按 global、all、published 或 imported 查询。`agents.watch` 在连接关闭时解除订阅。

本机普通实例按当前可用模型和默认绑定判定能否运行。外部引擎另查命令行和登录状态。派生的 `runnable` 只出现在查询和通知中。删除会检查忙碌会话、已有会话和 Space 引用。

启动不回写缺失的头像。创建默认实例前先确认记录文件不存在。已有的默认记录校验失败时保留原件并报告错误。

实例更新先经过设置版本检查，再进入名册写队列。更新默认模型前先校验同一请求的其他字段，设置写入成功后合并最新名册记录。并发使用同一版本时，后提交的一方收到 `CONFLICT`。
