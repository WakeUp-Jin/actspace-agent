# F3：后端现在给界面提供了什么、缺什么

对照 `docs/design-docs/多智能体协作/front-space-V1-接口与界面清单.md` 第 2、3、4 节。调查日期 2026-12-04，分支 `feat/multi-agent-v1`（HEAD e1ea05ba）。只读调查，没改仓库文件。路径都相对仓库根。

结论先说：服务方法基本齐了，第 2 节的每个接口都能找到对应方法；桌面主进程这一层（取服务、IPC、事件转推）一行都还没有。真正的后端缺口有 5 处，见第 9 节。

## 1. 共享契约（`packages/util/shared/src/space/`）

服务 id：`service-ids.ts:5-8`（`space.roster`、`space.service`、`space.board`、`im.subscription`）。`index.ts` 全部导出，类型都能从 `@actspace/shared` 取。

### 1.1 名册 `RosterService`（`agent.ts:106-131`）

| 方法 | 签名 | 行 |
| --- | --- | --- |
| list | `(options?: {scope?: "global"\|"all"}) => Promise<AgentRecord[]>`，默认只列全局 | agent.ts:107、97-100 |
| get | `(agentId) => Promise<AgentRecord \| null>` | agent.ts:108 |
| detail | `(agentId) => Promise<AgentDetail \| null>` | agent.ts:109 |
| create | `(AgentCreateInput) => Promise<AgentRecord>` | agent.ts:110 |
| update | `(agentId, AgentPatch) => Promise<AgentRecord>` | agent.ts:111 |
| promote | `(agentId, {name?}) => Promise<AgentRecord>`（「留下」） | agent.ts:113 |
| delete | `(agentId) => Promise<void>` | agent.ts:115 |
| deleteLocal | `({space}\|{session}) => Promise<string[]>`（Space 服务用，界面不用） | agent.ts:117 |
| agentOfSession / ownerOf / trackSession | 会话 → Agent 对照（内部用） | agent.ts:119、124、126 |
| sessionsOf | `(agentId, {limit?, before?}) => Promise<AgentSessionSummary[]>` | agent.ts:128 |
| observe | `(listener: (RosterChange) => void) => Unsubscribe` | agent.ts:130 |

关键类型：

| 类型 | 字段 | 行 |
| --- | --- | --- |
| `AgentRecord` | id（`agt_`）、name、description、avatar（序号）、model（`AgentModelRef \| null`）、scope（`"global" \| {space} \| {session}`）、origin（user / coordinator / evolved / migrated）、createdAt、promotedAt? | agent.ts:22-38 |
| `AgentModelRef` | model（ModelKey）、thinking（ThinkingLevel \| null）、connectionId?（V1 不接） | agent.ts:14-19 |
| `AgentCreateInput` | name、description?、avatar?、model?、scope?、origin?、id? | agent.ts:40-51 |
| `AgentPatch` | name?、description?、avatar?、model? | agent.ts:53-58 |
| `AgentDetail` | agent、config（`{bundles: string[], contextFiles: string[]}`，只给名字）、spaces（`{spaceId, spaceName, sessionId, role}`）、recentSessions（最近 20 条，`{sessionId, title?, updatedAt, spaceId?}`） | agent.ts:61-88；条数 packages/space/roster/src/service.ts:43-51 |
| `RosterChange` | `added` / `updated` / `promoted`（带 agent）、`removed`（带 agentId） | agent.ts:90-95 |

### 1.2 Space `SpaceService`（`space.ts:179-202`）

| 方法 | 签名 | 行 |
| --- | --- | --- |
| list | `() => Promise<SpaceSummary[]>`，含已归档 | space.ts:180 |
| get | `(spaceId) => Promise<SpaceDetail \| null>` | 181 |
| create | `(SpaceCreateInput) => Promise<SpaceDetail>` | 182 |
| update | `(spaceId, SpacePatch) => Promise<SpaceRecord>` | 183 |
| addMember | `(spaceId, AddMemberInput) => Promise<AddMemberResult>` | 184 |
| removeMember | `(spaceId, agentId) => Promise<void>` | 185 |
| previewArchive / archive / restore | 归档前预览（`{runningMembers}`）、归档、取回 | 186-188 |
| previewDelete / delete | 删除前预览（`{runningMembers, localAgents[], libraryFileCount}`）、删除 | 189-190 |
| messages | `(spaceId, {before?, limit?}) => Promise<{entries, nextBefore?}>` | 192 |
| library | `(spaceId) => Promise<SpaceLibraryEntry[]>`（`{path, origin, size, modifiedAt}`） | 193 |
| deliver | 投递（后端内部用；订阅模块、tool-space 调） | 195 |
| suggestKeep | 协调 Agent 提议留下（工具用，界面不调） | 197 |
| sessionContext | 一条会话的 Space 信息（内部用） | 199 |
| observe | `(spaceId, listener: (SpaceChange) => void) => Unsubscribe` | 201 |

关键类型：

| 类型 | 字段 | 行 |
| --- | --- | --- |
| `SpaceRecord` | id（`spc_`）、name、avatar、instructions、workDir?、coordinator（`{sessionId, model}`）、members、state（`active \| archived`）、createdAt、archivedAt? | space.ts:38-53 |
| `SpaceMember` | agentId、sessionId、addedBy（user / coordinator）、location（`local`）、joinedAt、worktree?（`{path, branch, baseBranch}`） | space.ts:17-28 |
| `MemberStatus`（7 种） | awaiting-decision / error / working / has-result / idle / stopped / halted；常量数组 `MEMBER_STATUSES` | space.ts:60-61 |
| `SpaceMemberState` | status、pendingInbox?（stopped 时的来信数） | space.ts:63-67 |
| `SpaceMemberView` | SpaceMember + SpaceMemberState + name、description、avatar、local | space.ts:70-77 |
| `SpaceDetail` | space、coordinator（`SpaceCoordinator & SpaceMemberState`）、members（`SpaceMemberView[]`） | space.ts:79-85 |
| `SpaceSummary` | id、name、avatar、state、memberCount、awaitingDecision、createdAt、archivedAt? | space.ts:88-98 |
| `SpaceCreateInput` | name、instructions?、workDir?、avatar?、memberAgentIds?、coordinatorModel? | space.ts:100-108 |
| `SpacePatch` | name?、instructions?、workDir?（null 清掉）、avatar?、coordinatorModel? | space.ts:110-117 |
| `AddMemberInput` | `{addedBy, agentId}` 或协调 Agent 专用 `{addedBy:"coordinator", create}` | space.ts:126-128 |
| `AddMemberResult` | member、agent、created | space.ts:130 |
| `SpaceChange`（实时事件） | 见第 3 节 | space.ts:150-158 |
| 角色、会话归属 | `SpaceRole`、`SessionSpaceRef {spaceId, role}`、`SessionOwnership {ownerAgentId?, space?}` | common.ts:25、32、44 |
| 错误 | `SpaceServiceError` 带 `code`（NOT_FOUND / INVALID_ARGUMENT / CONFLICT / ARCHIVED / NOT_MEMBER / NOT_GLOBAL …）和中文 `message` | common.ts:46-67 |

### 1.3 看板 `SpaceBoardService`（`board.ts:91-105`）

| 方法 | 签名 | 行 |
| --- | --- | --- |
| read | `(spaceId) => Promise<BoardSnapshot>`（`{spaceId, version, tasks[], notices[]}`，通知含已撤回的） | board.ts:92、56-63 |
| addTask / updateTask / postNotice / withdrawNotice | 写入，按 actor 查权限；用户不写（K7），界面不用 | 93-96 |
| openTasksOf / noticeDigest | 内部用 | 98、100 |
| observe | `(spaceId, listener: (BoardChange) => void) => Unsubscribe` | 102 |
| forget | Space 删除时清理 | 104 |

类型：`BoardTask`（id T1…、title、detail、assignee、status、note?、createdAt、updatedAt，board.ts:13-25）、`BoardNotice`（id N1…、text、author、createdAt、withdrawnAt?，27-34）、`BoardChange`（`{type: task-added \| task-updated \| notice-added \| notice-withdrawn, …, seq, at, by}`，47-54）、`BoardTaskStatus` 五种（5）。

### 1.4 订阅 `SubscriptionService`（`subscription.ts:272-300`）

| 方法 | 签名 | 行 |
| --- | --- | --- |
| list | `(spaceId) => Promise<SubscriptionView[]>`（记录 + status） | 274 |
| create / update / delete | `(spaceId, SubscriptionInput)` / `(spaceId, id, SubscriptionPatch)` / `(spaceId, id)` | 275-277 |
| test | `(source, SourceTestInput) => Promise<{ok, message?}>`；账号没带密钥时服务自己按 `account.id` 读已存的密钥（packages/im/subscription/src/service.ts:229-247），保存前后都能测 | 279 |
| sources | `() => SourceDefinition[]`（同步） | 281 |
| registerSource | 来源插件登记用，界面不用 | 282 |
| listAccounts / saveAccount / deleteAccount | `() => SourceAccount[]` / `(SourceAccountInput) => SourceAccount` / `(id)` | 284-286 |
| listProposals / propose | 提议列表（含 pending / approved / rejected）；propose 是工具用 | 288-289 |
| decideProposal | `(spaceId, proposalId, {decision:"reject"} \| {decision:"approve", subscription: SubscriptionInput}) => Promise<SubscriptionView \| null>` | 291 |
| replyExternal | 工具用 | 293 |
| setSpaceArchived / forgetSpace | Space 服务调，界面不用 | 296、298 |
| observe | `(spaceId, listener: (SubscriptionChange) => void) => Unsubscribe` | 299 |

类型：

| 类型 | 字段 | 行 |
| --- | --- | --- |
| `SourceDefinition`（来源） | kind、displayName、configSchema（`{account: SourceField[], filter: SourceField[]}`）、supportsReply | 26-33、24 |
| `SourceField`（表单字段） | key、label、type（text / multiline / secret / number / boolean / select / list）、required?、description?、placeholder?、options?、default?、generate?（secret 空着保存时后端生成） | 10-21 |
| `SourceAccount`（账号） | id、kind、name、config、**hasSecret**、createdAt、updatedAt | 77-86 |
| `SourceAccountInput` | id?、kind、name、config、secret?（不给 = 不变，空串 = 清除） | 88-96 |
| `SubscriptionRecord` | id、spaceId、name、source、account?、filter、replyAllowed、enabled、hasSecret、createdAt、createdBy | 101-117 |
| `SubscriptionInput` / `Patch` | name、source、account?、filter?、replyAllowed?、enabled?、secret?、createdBy?；Patch 不含 source、createdBy | 119-130 |
| `SubscriptionStatus` / `View` | state（connecting / connected / error / disabled / stopped）、reason?、lastEventAt?；View = Record + status | 132-142 |
| `SubscriptionProposal` | source、name?、filter?、replyAllowed?、reason、id、spaceId、proposedAt、status | 145-158 |
| `SubscriptionChange` | `status` / `proposed` / `reply`（回复外部的 pending → replied / failed） | 161-165 |

### 1.5 消息流水（`message.ts`）

`SpaceMessageIndexEntry`（seq、id、at、kind: agent / result / external / reply、from、to[]、preview 前 80 字、outcome?、eventId?，36-50）；`SpaceParty`（user / coordinator / agent{agentId,name?} / external{source,name?}，9-13）；`SpaceMessagePage`（59-64）。流水只有索引，正文只在收信会话的信箱里。

## 2. 第 2 节每个接口 → 后端方法

| 清单接口 | 后端方法 | 状态 |
| --- | --- | --- |
| `agents.list` | `RosterService.list()`（默认全局；`{scope:"all"}` 连局部） agent.ts:107 | 有 |
| `agents.get` | `RosterService.detail(id)`：身份、模型、config 摘要、spaces、recentSessions；更多记录用 `sessionsOf` 分页。agent.ts:109、128 | 有。配置摘要只有包名、文件名清单（`AgentConfigSummary`，agent.ts:61-64） |
| `agents.create` | `RosterService.create(input)`，默认 scope=global、origin=user。agent.ts:110 | 有 |
| `agents.update`（名字、说明、头像、模型） | `RosterService.update(id, patch)`。agent.ts:111 | 有 |
| `agents.promote` | `RosterService.promote(id, {name?})`。agent.ts:113；Space 服务订阅名册变化，自动发 `members-changed`（packages/space/space/src/service.ts:76-83） | 有 |
| `agents.delete` | `RosterService.delete(id)`；它名下会话保留归属变只读，Space 服务自动移除成员（service.ts:70-74）。agent.ts:115；实现 packages/space/roster/src/service.ts:102、115-123 | 有。删除前没有「预览」方法，影响面靠 `detail().spaces` 自己拼 |
| `spaces.list` | `SpaceService.list()`（含归档、awaitingDecision 数）。space.ts:180 | 有 |
| `spaces.get` | `SpaceService.get(id)`：说明、workDir、成员加状态、协调 Agent 的 sessionId 和状态。space.ts:181 | 有。协调 Agent「工作记录」就是 `coordinator.sessionId` 那条会话，用现有会话接口读 |
| `spaces.create` | `SpaceService.create(input)`。space.ts:182 | 有 |
| `spaces.update`（名字、说明、工作目录、协调模型） | `SpaceService.update(id, patch)`，`workDir: null` 清掉，`coordinatorModel`。space.ts:183；实现 service.ts:214-237（改 workDir 时同步各会话的工作区） | 有 |
| `spaces.addMember` / `removeMember` | `addMember(id, {addedBy:"user", agentId})` / `removeMember(id, agentId)`。space.ts:184-185 | 有 |
| `spaces.archive` / `restore` / `delete` | `archive` / `restore` / `delete`，另有 `previewArchive`、`previewDelete`（界面要的确认提示）。space.ts:186-190 | 有 |
| `spaces.board` | `SpaceBoardService.read(spaceId)`。board.ts:92 | 有（在看板服务上，不在 SpaceService 上，space.ts:177 注释已说明） |
| `spaces.messages` | `SpaceService.messages(id, {before, limit})`。space.ts:192 | 有 |
| `spaces.library` | `SpaceService.library(id)`（只给列表）。space.ts:193 | 有。清单只要列表，没有读文件内容的方法 |
| `spaces.observe` / `unobserve` | `SpaceService.observe(id, listener)` 返回取消函数。space.ts:201 | 有 |
| `subscriptions.list` | `SubscriptionService.list(spaceId)`，带 status。subscription.ts:274 | 有 |
| `subscriptions.create` / `update` / `delete` | 同名方法。subscription.ts:275-277 | 有（开关用 `update(…, {enabled})`） |
| `subscriptions.test` | `SubscriptionService.test(source, input)`。subscription.ts:279 | 有 |
| `subscriptions.sources` | `SubscriptionService.sources()`（同步，带 configSchema）。subscription.ts:281 | 有 |
| `subscriptions.accounts.list/save/delete` | `listAccounts` / `saveAccount` / `deleteAccount`。subscription.ts:284-286 | 有，读回只有 `hasSecret`（见第 6 节） |
| `subscriptions.proposals.decide` | `decideProposal(spaceId, proposalId, decision)`；待办提议列表用 `listProposals(spaceId)`。subscription.ts:288、291 | 有 |
| 新建会话入参 `agentId` | 后端：`AgentApplicationContract.createMainSession(…, ownership?: {agentId?, space?})`（packages/core/agent-service/src/application.ts:139、351）；Host RPC `sessions.create` 已接 `agentId` 并校验全局（packages/host/agent-host/src/rpc.ts:124-138，校验 lifecycle.ts:8、apps/cli/src/runtime-v2/host.ts:67-73）。**桌面端没接**：`SessionCreateInput` 没有 agentId（packages/util/shared/src/ipc/sessions.ts:71-82）；入参检查没列（apps/desktop/src/main/ipc/guards.ts:225-233）；`registry.createSession` 不收 ownership（apps/desktop/src/main/runtime-v2/runtime-registry.ts:234-251）；`sessions.create` 处理器直接调它（fixed-renderer-ipc.ts:156-170） | 后端有，桌面端 4 处要改（见缺口 G6） |
| 会话列表、摘要的 ownerAgentId / space | **已贯通**：`RuntimeSessionListItem`（runtime-v2/runtime.ts:24）、`SessionListItem`（session-list.ts:12-13）、投影（runtime-v2/projection.ts:57-58、390-391）、`sessions.list` 过滤掉带 space 的会话并带出 `ownerAgentId`（fixed-renderer-ipc.ts:131-136、753-757；测试 apps/desktop/src/main/test/session-space-list-ipc.test.ts）、listPage 同样（session-list-page.ts:37-43） | 有 |
| 「Harness 自进化」页按 Agent | 服务有（见第 5 节），桌面端 IPC 没传 | 服务有，IPC 缺 |

## 3. 第 3 节每个实时事件 → 服务上的订阅形状

订阅入口一共 4 个，都是「`observe(…, listener) => Unsubscribe`」，推的是变化，不是现状（先用 `get` / `list` 取一份现状）：

| 入口 | 形状 | 行 |
| --- | --- | --- |
| `SpaceService.observe(spaceId, (change: SpaceChange) => void)` | 一个 Space 的事件总线；第一个监听者进来时才去接看板和订阅的变化，最后一个走了就断开（service.ts:497-520）。它已经把看板和订阅的变化转发进来，桌面端只需订这一个 | space.ts:201 |
| `SpaceBoardService.observe(spaceId, (BoardChange) => void)` | 看板自己的，已被 Space 服务转成 `board-changed` | board.ts:102 |
| `SubscriptionService.observe(spaceId, (SubscriptionChange) => void)` | 已被 Space 服务转成 `subscription` | subscription.ts:299 |
| `RosterService.observe((RosterChange) => void)` | 全局，不分 Space | agent.ts:130 |

事件对照（`SpaceChange`，space.ts:150-158）：

| 清单事件 | 后端事件 | 带什么 | 能直接转推吗 |
| --- | --- | --- | --- |
| `space-changed` | `{type:"space-changed", space: SpaceRecord}`，create、update、归档、取回时发（service.ts:202、758） | 新 SpaceRecord | 能 |
| `members-changed` | `{type:"members-changed", members: SpaceMemberView[]}`，加人、移人、名册变化（改名、promote、删除）时发（service.ts:76-83、278、307） | 整个新成员列表 | 能 |
| `member-status` | `{type:"member-status", sessionId, agentId?, role, state: SpaceMemberState}`，只在 status 或 pendingInbox 变了才发（service.ts:555-564） | 成员（sessionId + agentId，协调 Agent 没有 agentId、role=coordinator）、新状态 | 能 |
| `board-changed` | `{type:"board-changed", change: BoardChange}` | 变了的那一条（带 seq、at、by） | 能 |
| `message` | `{type:"message", entry: SpaceMessageIndexEntry}`（service.ts:446） | 流水一行（谁发给谁、时间、80 字 preview、结局） | 能 |
| `subscription-status` / `subscription-proposed` | 合成一个 `{type:"subscription", change: SubscriptionChange}`，change.type 为 `status` / `proposed` / `reply` | 订阅 id + 新状态；或整个提议；或回复阶段 | 能，但名字和清单不同：界面按 `change.type` 分。另多了清单没写的 `reply`（外部回复的发送中 → 已发 / 失败，subscription.ts:164-165），界面画「对外回复」那一行要用 |
| `keep-suggested` | `{type:"keep-suggested", agentId}`（service.ts:463，同一个 Agent 只发一次） | 哪个 Agent | 能，但只发一次、不可重放，见缺口 G4 |
| 名册变化（全局事件） | `RosterService.observe` 的 `RosterChange`（added / updated / promoted / removed） | 整条 AgentRecord 或被删的 id | 能 |

缺的事件见第 9 节：Space 列表的全局变化（G1）。

触发方式（影响「何时推」）：`member-status` 靠 Space 插件监听会话事件（`session/event`，只认 agent-service 的 run / task / queue 事件、`permission/asked`、`permission/decided`、`agent/inbox/spliced`，packages/space/space/src/plugin.ts:112-130），再调 `SpaceManager.sessionChanged`（service.ts:526）。正文流式输出不进这条通道。

## 4. 第 4 节成员状态：后端已经算好

七种状态**已经由后端算好**，界面不用拼：

| 位置 | 内容 |
| --- | --- |
| 计算 | `SpaceManager.sessionChanged`（packages/space/space/src/service.ts:526-565），优先级固定：Space 已归档 → `halted`；有待处理审批 → `awaiting-decision`；有运行中的轮次 → `working`；上一轮结局是 failed 或 step-limit → `error`；会话处于暂停 → `stopped`（带 `pendingInbox` = 信箱里没读的来信数）；`#unread` 里有它 → `has-result`；其余 `idle` |
| 事实来源 | `sessionFacts` 从会话日志投影：`running`、`finished.outcome`、`paused`、`approvals`（`permission/asked` / `permission/decided`），packages/space/space/src/session-state.ts:14-24、47-113；来信数 `MainAgentInbox(session).pending()` |
| 存放 | 内存表 `#memberStates`（service.ts:61）；`get()` / `list()` 通过 `#detail` 直接带上（service.ts:696-722、131-145）；`list()` 的 `awaitingDecision` 由它数出来（141） |
| 推送 | 状态变了才发 `member-status`（service.ts:555-564） |
| 启动时 | `start()` 对每个未归档 Space 的每条会话各算一次（service.ts:107-129） |

要注意：

1. 「有结果」依赖 `SpaceManager.markViewed(sessionId)`（service.ts:522-525）：用户打开那条会话的标签时必须调它，状态才会从 `has-result` 回到 `idle`。它**不在 `SpaceService` 接口上**，也没有任何调用方（只有测试 packages/space/space/src/test/service.test.ts:284 用）。见缺口 G2。
2. `has-result` 只在内存里（`#unread` 集合，service.ts:62），应用重启后丢，重启后这些成员显示 `idle`。这和清单「最近一轮正常结束，之后用户没打开过它的标签」不完全一样，属于可接受的简化，需要前端知道。
3. `error` 一直保持到下一轮开始（`facts.finished` 不清），用户查看不会清掉。
4. `has-result` 只由「正常结束」（outcome=done）置位（service.ts:536）。

## 5. 「Harness 自进化」页 + 统计的 agentId 筛选

| 层 | 现状 | 行 |
| --- | --- | --- |
| 服务接口 | `listEdits(filter?: {agentId?})`、`history(filter?)` 有筛选；`overview()` 无筛选（待审核数、处理中数是全局的）；`decide` 带 `agentName`（普通会话长出 Agent 时问名字）；`EvolutionEditSummary.agentId / agentName / createsAgent`、`EvolutionHistoryEntry.agentId` 都有 | packages/util/shared/src/harness-evolution.ts:80、109、134、162-167；实现 packages/harness-evolution/harness-engineer/src/service.ts:344、366 |
| 桌面桥接契约 | `listEdits: invoke<void,…>`、`history: invoke<void,…>`，**不收筛选**；`overview` 无入参 | packages/util/shared/src/desktop-bridge/contract.ts:159、165 |
| 入参检查 | `listEdits`、`history` 都是 `NO_INPUT`（不接受入参）；`decide` 已放行 `agentName` | apps/desktop/src/main/ipc/guards.ts:169、174、171 |
| 主进程处理器 | `listEdits()`、`history()` 不传筛选；`decide` 已透传 `agentName` | apps/desktop/src/main/harness-evolution/harness-evolution-ipc.ts:25、31、33 |
| mock | 两个也不收参数 | apps/desktop/src/renderer/mock/harness-evolution-fixture.ts:294、310 |
| 统计（Harness 统计页） | **已贯通**：`HarnessStatsFilter.agentId`（`"main"` 表示底座）→ 入参检查放行 `agentId` 字符串 → 处理器整个 `input` 透传 → 查询按 `c.owner_agent_id` 筛 | packages/util/shared/src/harness-stats.ts:30-36；apps/desktop/src/main/ipc/guards.ts:115；fixed-renderer-ipc.ts:666；packages/stats/stats-read-model/src/harness-stats-query.ts:46-49 |
| 统计（用量页 `usage.*`） | 没有 agentId 筛选（清单也没要求）；按小时的运行时表没有会话维度，不受影响（决策记录批 3） | — |

结论：统计页已贯通；「自进化」页的按 Agent 筛选**服务有、桌面 IPC 没传**。覆盖范围另见缺口 G7。

## 6. 订阅密钥

| 环节 | 做法 | 行 |
| --- | --- | --- |
| 存放 | 订阅模块通过 Host 端口 `actspace.host.subscription`（`{dataRoot, secrets: {get,set,delete}}`）读写，键是 `subscription:account:<id>` / `subscription:subscription:<id>` | packages/im/subscription/src/service-keys.ts:5-20 |
| 桌面端实现 | `SettingsService.subscriptionSecrets()` → `createSubscriptionSecretStore(store)`：写进 `secrets.json` 的 `providerCredentials`（和模型连接密钥同一个文件），走 SettingsStore 的串行写队列；校验键格式，不合规直接拒绝；注释写明值不进日志、不进 settings.json、不回给渲染进程 | apps/desktop/src/main/settings/service.ts:51-54；apps/desktop/src/main/settings/facades/subscription-secrets.ts:1-60 |
| 接到 Host | `desktop-host-adapter.ts` 把它登记成 `actspace.host.subscription` 端口；没传时没有该端口，订阅整组插件关掉并记 `SUBSCRIPTION_UNAVAILABLE` | apps/desktop/src/main/runtime-v2/desktop-host-adapter.ts:24、112；apps/desktop/src/main/index.ts:263；packages/core/runtime/src/startup/boot.ts:148-152 |
| 读回 | **只给「已设置」**：`SourceAccount.hasSecret`、`SubscriptionRecord.hasSecret`（subscription.ts:77-86、113），类型里没有密钥字段；`test()` 返回的消息会抹掉密钥（service.ts:229-247 的 `#redact`）；`SourceField.type==="secret"` 的值放进 filter 会被拒绝（service.ts:`#fields` 的 filterSecret 检查） | — |
| 写入 | `SourceAccountInput.secret` / `SubscriptionInput.secret`：不给 = 不变，空串 = 清除；secret 字段声明了 `generate` 时空着保存由后端生成 32 字节十六进制（subscription.ts:19、94、126；service.ts:`#prepareSecret`） | — |
| 注意 | 生成的密钥（如 webhook 签名密钥）界面要「重新生成」，但读回拿不到明文；界面要给用户看一次 webhook 地址和密钥的话，目前没有「读回一次」的方法（见缺口 G8，属产品决定） | — |

## 7. 清单里几个动作是否都有方法

| 动作 | 方法 | 备注 |
| --- | --- | --- |
| 删除 Agent | `RosterService.delete` agent.ts:115 | 有 |
| 局部变全局（promote） | `RosterService.promote(id, {name?})` agent.ts:113 | 有；Space 自动同步成员列表 |
| 局部 Agent「不用」（拒绝留下） | 没有方法 | 见缺口 G4 |
| 「留下」提议（keep）怎么落地 | 提议由 `SpaceService.suggestKeep`（工具调）→ 事件 `keep-suggested`；用户点「留下」= `promote` | 提议状态不暴露，见 G4 |
| 订阅提议 decide | `SubscriptionService.decideProposal` subscription.ts:291 | 有；同意时要带用户补全的 `SubscriptionInput`，拒绝只给 `{decision:"reject"}` |
| 成员模型修改 | `RosterService.update(agentId, {model})`（成员是全局 Agent 时，改一处所有 Space 都变）；协调 Agent 用 `SpaceService.update(id, {coordinatorModel})` | 有；下一次叫醒时才生效（模型在 `#prepare` 里读，service.ts:`#prepare`） |
| Space 设置：协调模型、工作目录、名字、说明 | `SpaceService.update(id, SpacePatch)` space.ts:110-117 | 有 |
| 订阅开关 | `SubscriptionService.update(…, {enabled})` | 有 |

## 8. 桌面主进程怎么拿到 profile 里的服务

| 项 | 现状 | 行 |
| --- | --- | --- |
| 取法 | `profileService(profile, id)`，用 `profile.context.get(id)` 按 id 取，类型来自 `ProfileServices` | apps/desktop/src/main/runtime-v2/profile-service.ts:10-12 |
| 类型表 | `ProfileServices` 现在**只有 `space.roster`**；`space.service`、`space.board`、`im.subscription` 没登记（所以主进程里取不到类型） | packages/core/runtime/src/startup/profile-services.ts:24-37、43-56 |
| 现成范例（取名册） | CLI 主机：`profileService(profile, "space.roster")` 取名册并做 `refuseNewSession` 校验 | apps/cli/src/runtime-v2/host.ts:60-73 |
| 桌面端范例（取一个服务 + 订阅其变化） | `DesktopRuntimeRegistry`：`harnessEvolution()` 取服务（`#profile && profileService(#profile, "harness.evolution")`）、`subscribeHarnessEvolution(listener)` 在 Host 重启后自动接到新服务（`#bindEvolutionNotifications`）、IPC 接线时传 `resolveEvolution: async () => runtimeRegistry?.harnessEvolution()`。同类还有 `statsReadModel()`、`pluginEdits()`（agent.runtime）、`contextTextBundles()`（context.texts） | apps/desktop/src/main/runtime-v2/runtime-registry.ts:172-178、182-190、193-196、536-562；apps/desktop/src/main/index.ts:285；apps/desktop/src/main/harness-evolution/harness-evolution-ipc.ts:1-45 |
| 桌面端现在对 Space 服务的使用 | 零：`apps/desktop/src/main` 里没有对 `space.*` / `im.subscription` 的任何引用；渲染层只有演示代码（`renderer/components/space/`，测试 `renderer/test/space-roster.test.tsx`） | grep 结果 |
| 服务确实在 Host 里 | 插件目录里 roster、space-board、space、subscription 以及五个来源都是 `loaders: host` | packages/core/runtime/src/plugin-catalog.ts:126-128、141-146 |
| `SPACE_SERVICE` 的类型 | 提供方的键是 `serviceKey<SpaceManager>`（具体类，不是 `SpaceService`），所以 `ServiceOf<typeof SPACE_SERVICE>` 带出 `markViewed`、`sessionChanged` 这两个接口外的方法 | packages/space/space/src/service-keys.ts:7 |
| 启动时机 | Space 服务在 `agent.runtime` 挂载后才 `start()`（恢复冷会话）；晚装载时插件自己调 | packages/space/space/src/plugin.ts:139-141 |

做法建议：照 `harness.evolution` 的写法，在 `DesktopRuntimeRegistry` 里加 `roster()`、`spaces()`、`subscriptions()`（取 board 同理）三个取法，并给 Space 的 observe 加一个「Host 重启后重新接上」的订阅层。

## 9. 缺口

按「前端要，后端没有」列，每条给建议加在哪个包。分两类：后端服务缺的（G1–G5），桌面端接线缺的（G6–G10，属于前端计划里要做的，列出来是为了防遗漏）。

### 9.1 后端服务缺的

| # | 缺什么 | 为什么要 | 建议加在哪 |
| --- | --- | --- | --- |
| G1 | **Space 列表的全局变化事件**：Space 新增、归档、取回、删除、改名，以及 `awaitingDecision` 数变化。现在 `SpaceChange` 只能先 `observe(spaceId)` 单个 Space；左栏的 Space 分区要显示所有 Space 和「等你决定」数量，没法只靠单个观察 | 清单第 3 节末尾只给了「名册」一个全局事件，漏了 Space 列表；第 5 节左栏分区「Space 列表、等你决定的数量」要实时更新 | 契约：`packages/util/shared/src/space/space.ts` 给 `SpaceService` 加 `observeAll(listener: (change: SpaceListChange) => void): Unsubscribe`，`SpaceListChange` 定义在同文件（`{type:"added"\|"updated"\|"removed", summary \| id}`）；实现：`packages/space/space/src/service.ts`（`#emit` 旁边加全局监听集合，在 create / `#save` / delete / `sessionChanged` 里发）。如果想先不动后端，前端只能对每个 Space 都 observe，不推荐 |
| G2 | **`markViewed` 不在接口上、没人调**：「有结果」状态回不到「空闲」 | 第 4 节「有结果：之后用户没打开过它的标签」 | 契约：`SpaceService` 加 `markViewed(sessionId: string): void`（`packages/util/shared/src/space/space.ts`，实现已有，`packages/space/space/src/service.ts:522`）；桌面端在用户打开成员标签时调（前端计划）。临时办法：`ProfileServices` 里按 `SpaceManager` 类型取，直接调类方法 |
| G3 | **成员状态没有「现在是什么」一次性接口** 之外的缺口：`spaces.get` 能拿到，但 `has-result` 重启后丢（`#unread` 是内存集合） | 重启后用户看不到哪些成员做完了 | 可选：把「最近一次正常结束但未查看」落到 Space 记录或统计库；V1 可接受丢失，只需在前端文档里写明。若要做：`packages/space/space/src/service.ts` + `storage.ts` |
| G4 | **「留下」提议对前端不可见、不可拒绝**：`keepSuggested`（已提议过的 Agent id 列表）只存在 `StoredSpace`（`packages/space/space/src/storage.ts:6`），不在共享的 `SpaceRecord` 类型上，`get()` 虽然运行时会带出（`service.ts` 的 `#detail` 直接放 `record`）但类型里没有；事件 `keep-suggested` 只在提议那一刻发一次；没有「不用」方法，卡片被忽略后下次打开不知道是否该再显示 | 清单「留下」卡片：协调 Agent 提议时出现，留下或不用；重新打开 Space 时要还原 | 契约：`packages/util/shared/src/space/space.ts` 的 `SpaceRecord` 加 `keepSuggested?: readonly string[]`，并给 `SpaceService` 加 `dismissKeep(spaceId, agentId): Promise<void>`（记到 `keepDismissed` 或把 id 移出 `keepSuggested` 另记）；实现在 `packages/space/space/src/service.ts`（`suggestKeep` 旁边，service.ts:451）和 `storage.ts` |
| G5 | **Agent 删除前没有影响预览**（对应 Space 有 `previewArchive` / `previewDelete`，Agent 没有）；以及删除全局 Agent 后，它名下会话的归属保留，界面显示成什么（名字查不到）要有约定 | 名册页「删」要确认；会话列表行首头像 | 可选：`packages/util/shared/src/space/agent.ts` 的 `RosterService` 加 `previewDelete(agentId)`（在哪些 Space、几条会话），实现在 `packages/space/roster/src/service.ts`。不做的话，前端用 `detail(id).spaces` + `sessionsOf` 自己拼 |

### 9.2 桌面端接线缺的（前端计划做，列出防遗漏）

| # | 缺什么 | 位置 |
| --- | --- | --- |
| G6 | 新建会话的 `agentId`：桥接入参类型 `SessionCreateInput`（`packages/util/shared/src/ipc/sessions.ts:71`）、入参检查（`apps/desktop/src/main/ipc/guards.ts:225` 的 `optionalShape` 加 `agentId: "string?"`）、处理器 `sessions.create` 先查名册是全局 Agent 再往下传（`fixed-renderer-ipc.ts:156`，可复用 `apps/cli/src/runtime-v2/host.ts:67` 同一条规则）、`DesktopRuntimeRegistry.createSession` 加 `ownership` 参数（`runtime-registry.ts:234`，`app.createMainSession` 已支持第六个参数）、mock 默认实现 |
| G7 | 自进化页按 Agent：契约 `harnessEvolution.listEdits` / `history` 改成收 `EvolutionAgentFilter`（`desktop-bridge/contract.ts:159、165`）、入参检查 `NO_INPUT` 换成检查 `{agentId?: string}`（`guards.ts:169、174`）、处理器透传（`harness-evolution-ipc.ts:25、33`）、mock（`harness-evolution-fixture.ts:294、310`）。**`overview()` 没有筛选**（`harness-evolution.ts:163`）：页面顶部的「待审核 N」是全局的，按 Agent 看时数量对不上，需要决定是否加 `overview(filter?)` |
| G8 | 取服务：`ProfileServices` 加 `space.service`（用 `SPACE_SERVICE`，来自 `@actspace/space`）、`space.board`（`@actspace/space-board`）、`im.subscription`（`@actspace/subscription`）三项，`packages/core/runtime/src/startup/profile-services.ts:24-56`，同步改 `profile-services.test.ts` 的对照；`DesktopRuntimeRegistry` 加三个取法 |
| G9 | 三组 IPC（`agents` / `spaces` / `subscriptions`）和事件转推（Space、名册）：通道常量、契约、入参检查、mock、`pnpm check:ipc-channels` 都没有。事件转推要仿 `subscribeHarnessEvolution`，且 Host 重启后要重新接服务（旧服务销毁、监听丢失） |
| G10 | 错误跨 IPC：后端抛 `SpaceServiceError`（带 `code`），Electron IPC 只会把 `message` 带到渲染层，`code` 会丢。界面要按 `code` 区分（NOT_GLOBAL、ARCHIVED、NOT_MEMBER、CONFLICT…）的话，主进程处理器要把它转成 `{ok:false, code, message}` 的结果对象。`message` 已是中文，直接展示可行 |

### 9.3 产品层面要先定的（后端能做但没定）

| # | 事项 | 现状 |
| --- | --- | --- |
| G11 | 生成的订阅密钥（webhook 签名密钥）给用户看一次 | 读回只有 `hasSecret`（subscription.ts:113），没有「创建时返回一次明文」的结果。要做的话在 `SubscriptionService.create` / `saveAccount` 的返回里加一次性字段（`packages/util/shared/src/space/subscription.ts` + `packages/im/subscription/src/service.ts`） |
| G12 | 库文件的读取 / 在 Finder 中显示 | 清单只要列表，`library()` 只给 `{path, origin, size, modifiedAt}`，库目录路径是 `~/.actspace/spaces/<id>/library/`（`HOME_LAYOUT`），点击打开需要主进程自己拼路径 |
| G13 | 「会话里长出了 Agent」提示 | 名册事件 `added`（origin=evolved，scope `{session}`）会发；没有专门事件说明「是哪条会话长出来的」，要靠 `scope.session` 对应当前打开的会话。够用，只是前端要这样接 |

## 附：已核对为齐全的部分（防重复查）

- 会话读、发消息、审批、停止：Space 里每个 Agent 的对话就是一条会话，走现有会话 IPC；审批请求已带 `ownerAgentId`（`packages/util/shared/src/runtime-v2/permission.ts:99-100`，`apps/desktop/src/main/runtime-v2/approval-broker.ts`）。
- 带 Space 字段的会话不进普通列表：`sessions.list`（fixed-renderer-ipc.ts:134）、`listPage`（session-list-page.ts:37-39）都过滤了。但**也就没有「按 Space 列会话」的桌面接口**；Space 里要打开成员会话，用 `spaces.get` 里的 `sessionId` 直接读（`sessions.get` 不过滤 Space 会话，fixed-renderer-ipc.ts:137-143）。后端有 `listSessionsBySpace`（packages/core/runtime/src/session/session-controller.ts:264），用不上。
- 只读准入：归档 Space 或被移出的成员，用户写操作被拒（`SpaceManager.admission`，service.ts:472-491；Host 已接，批 6 修过）。界面发送按钮要对 `halted` 状态禁用，并展示错误文字。
