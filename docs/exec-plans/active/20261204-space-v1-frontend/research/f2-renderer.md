# F2 渲染层接入点调查

只读调查，截至 2026-12-04，分支 `feat/multi-agent-v1`。路径缩写：`R/` = `apps/desktop/src/renderer/`，`S/` = `R/components/space/`，`C/` = `R/components/`，`SH/` = `packages/util/shared/src/`，`M/` = `apps/desktop/src/main/`。行号是读到的当前版本，改完会漂。

## 0. 先看结论

| 项 | 结论 |
| --- | --- |
| 最大的现成底座 | 右栏「侧边对话」`C/right-panel/side-chat/SideChatView.tsx:50-60` 已经能在**非当前会话**上复用同一套消息组件（`SessionProjectionScope` + `useSessionTranscript` + `useSessionDrafts` + `TurnView` + `Composer`）。Space 每个标签是一条会话，照这个写，不用改 App 的「当前会话」模型 |
| 最大的改动面 | ① `S/` 整目录重写（约 3700 行，其中真正保留的只有标签栏、头像、左栏分区、几个纯函数）；② `C/WorkbenchLayout.tsx`（现 489 行，加 Space 会超 500 行，要先抽）；③ 契约新增三个域 + 现有 `sessions.create` 加 `agentId`，每个都要走七步（常量、契约、main 注册、guard、mock、api、检查） |
| 后端已就位的部分 | `SessionListItem` 已有 `ownerAgentId`、`space`（`SH/session-list.ts:12-13`）；main 列表已排除 Space 会话（`M/runtime-v2/fixed-renderer-ipc.ts:134`、`SH/session-list-page.ts:39`）；`HarnessStatsFilter.agentId`（`SH/harness-stats.ts:32`）和 `EvolutionAgentFilter`（`SH/harness-evolution.ts:109`）都已在共享类型里 |
| 契约还缺的 | `desktopBridgeContract` 里没有 `agents`/`spaces`/`subscriptions` 域（`SH/desktop-bridge/contract.ts` grep 无）；`SessionCreateInput` 没有 `agentId`（`SH/ipc/sessions.ts:71-83`），共享类型 `SessionOwnershipInput`（`SH/space/common.ts:41`）还没接进去；main 的 create handler 没传 agentId（`M/runtime-v2/fixed-renderer-ipc.ts:159-167`） |
| 主要风险 | 见末尾第 11 节 |

## 1. `components/space/` 逐文件

### 1.1 挂载方式（先说清楚）

| 点 | 位置 | 说明 |
| --- | --- | --- |
| 开关 | `S/space-demo-enabled.ts:2` | `SPACE_DEMO_ENABLED = import.meta.env.DEV`；清单第 6 节说 D23（只在开发构建出现）接真实数据后作废 |
| 视图状态 | `C/Sidebar.tsx:14` | `SidebarView = "chat" \| "settings" \| "extensions" \| "evolution" \| "space"`；状态在 `C/WorkbenchLayout.tsx:82`（`useState<SidebarView>`），不是路由 |
| Space 分支总开关 | `C/WorkbenchLayout.tsx:85` | `isSpace = SPACE_DEMO_ENABLED && view === "space"` |
| 中栏 | `C/WorkbenchLayout.tsx:264-265` | `isSpace` 时 `mainContent = <SpaceWorkbench />` |
| 顶栏 | `C/WorkbenchLayout.tsx:300`（标题 "Space"）、`:418`（`center` = `SpaceTabBar`）、`:419`（`centerTrailing` = `SpaceDemoHelpButton`）、`:434`（`rightLeading` = `SpaceObjectMenu`） | |
| 右栏 | `C/WorkbenchLayout.tsx:370`（`<SpaceRightPanel />`）、`:386-387`（`hasRightPanel`/`rightPanelShown`）、`:470-476`（窄屏浮层关闭 `closeSpacePanel`） | 右栏开关来自 `useSpacePanelBinding`（`:87-93`），喂给 `usePanelLayout`（`:98-100`） |
| 侧栏 | `C/Sidebar.tsx:74-77`（`newSpace`、`enterSpace`、选中态让位）、`:93-95`（NewSpaceAction）、`:116-123`（ActorRosterAction）、`:129`（SpaceSidebarSection）、`:138`（`leading` = SpaceSoloChatRows）；`:8-9` import | `onNewSpace` 由 `WorkbenchLayout.tsx:367` 传入 |
| 新建弹窗 | `C/WorkbenchLayout.tsx:94`（`newSpaceOpen`）、`:484`（NewSpaceDialog，`onCreated` → `handleSelectView("space")`） | |
| 按需加载 | `C/lazy-pages.tsx:19-36` | 六个 `lazy()`，非演示时退成 `Disabled` 空组件；用到 Space 的 6 个 export：`SpaceWorkbench`、`SpaceRightPanel`、`SpaceObjectMenu`、`SpaceTabBar`、`SpaceDemoHelpButton`、`NewSpaceDialog` |
| 进窄屏 | `C/WorkbenchLayout.tsx:172-177`（`handleSelectView`） | 进 Space 且窄屏时先收右栏 |
| 开发直达 | `C/harness-stats/dev-start.ts:24`（`devStartView()`） | `WorkbenchLayout.tsx:82` 初值用它，URL 参数进 Space 要在这里加 |

### 1.2 每个文件（建议对照清单第 7 节）

「被谁引用」只列直接引用方；`测试` 指 `R/test/space-*.test.*`（共 9 个文件，随 `S/` 一起改）。

| 文件（`S/` 下） | 行数 | 做什么 | 被谁引用 | 建议 |
| --- | --- | --- | --- | --- |
| `space-demo-enabled.ts` | 2 | 开发构建开关 | `lazy-pages.tsx:2`、`WorkbenchLayout.tsx:31`、`Sidebar.tsx:9`、`use-space-panel-binding.ts:2` | 删（D23 作废）；同步删 `lazy-pages` 的 `Disabled` 分支，`Sidebar.tsx:74`、`WorkbenchLayout.tsx:85,367,484` 的条件 |
| `use-space-panel-binding.ts` | 34 | 右栏开关绑到 demo store，非演示是空实现 | `WorkbenchLayout.tsx:34` | 改：绑到真实 Space 视图状态；去掉演示空实现 |
| `SpaceWorkbench.tsx` | 32 | 中栏外壳：提示条、对话/名册/一对一、输入区 | `lazy-pages.tsx:20` | 改：保留 grid 外壳（`pt-[var(--window-chrome-strip-height)]` 已让位），去 `SpaceDemoNotice`、`ActorSoloChat` |
| `SpaceSidebarSection.tsx` | 157 | 左栏的 Space 分区、新建 Space 入口、名册入口、一对一行 | `Sidebar.tsx:8` | 改：保留分区结构；数据换真实 `spaces.list`；`SpaceSoloChatRows`（`:130`）删，一对一对话是真会话（见第 2 节）；`DEMO_TAG_CLASS`（`:15`）删 |
| `SpaceRightPanel.tsx` | 81 | 右栏外壳，复用 `RightPanelTabStrip`/`RightPanelLauncherList`，按上下文给标签 | `lazy-pages.tsx:23` | 改：外壳保留；`switch (active?.kind)`（`:62-77`）换成真面板，去 `memory`、`Caption` 里的「Actor、库、记忆」；加成员/看板/动态 |
| `SpaceDemoNotice.tsx` | 17 | 常驻「开发中」条 | `SpaceWorkbench.tsx` | 删 |
| `SpaceNoticeToast.tsx` | 16 | 底部轻提示 | `SpaceWorkbench.tsx` | 改：保留，数据换真实事件（订阅提议、`keep-suggested` 等） |
| `avatar/ActorAvatar.tsx` | 53 | `ActorAvatar`、`SpaceAvatar`、`actorImage` | 约 12 处（NewSpaceDialog、ApprovalTray、ActorGroups、ActorRoster、SpaceSidebarSection、SpaceTabBar 等） | 保留，改名 Agent，入参从 demo 类型换共享类型；左栏会话行首头像要复用它（见第 2 节） |
| `avatar/avatar-assets.ts` | 46 | 角色图/小球/Space 图的哈希取图 | ActorAvatar、space-demo-store、KeepActorCard | 保留；注意图片在 `R/assets/space/*`、`R/assets/subagents/*` |
| `dialogs/NewSpaceDialog.tsx` | 90 | 新建 Space 弹窗 | `lazy-pages.tsx:35` | 改：字段「说明」「工作目录」「成员」（清单第 5 节），调 `spaces.create` |
| `dialogs/SpaceDemoHelpDialog.tsx` | 51 | 演示说明弹窗 | `lazy-pages.tsx:32` | 删（连同 `WorkbenchLayout.tsx:419` 的 `centerTrailing`） |
| `dock/SpaceDock.tsx` | 87 | 输入区上方：审批托盘 + 状态胶囊 + Composer；含 `useFlash` | SpaceWorkbench | 改：胶囊计数改用后端算好的成员状态（清单第 4 节：界面不自拼）；`:75` 的「名册页没有输入区」判断随视图改 |
| `dock/ApprovalTray.tsx` | 54 | 待批准操作列表，可直接处理 | SpaceDock | 改：数据换成真实待审批（`approvalsApi.listPending`，见第 5 节） |
| `dock/SpaceComposer.tsx` | 111 | 把 `Composer` 接到 demo store；自画协调 Agent 状态行 | SpaceDock | 换：删 `CoordStatusRow`（`:23-52`，「只读，交事给 Actor」按 D31 去掉）、`toSnapshot`、内存草稿；改走 `Composer` 的真实 props（见第 5 节） |
| `model/types.ts` | 264 | demo 数据类型 | 几乎全部 | 重写（清单第 7 节）；类型改从 `@actspace/shared` 来（`SH/space/*`） |
| `model/space-demo-store.ts` | 462 | 定时器脚本 + 假数据 store | `use-space-demo.ts`、测试 | 删，换成真实 store（带 `subscribe` 的小对象，`useSyncExternalStore`，不引入状态库） |
| `model/use-space-demo.ts` | 30 | `useSpaceDemoState/Actions/Selector` | 约 25 处 | 改名 `use-space-*`，保留这三个 hook 的形状，调用方改动最小 |
| `model/selectors.ts` | 300 | 纯函数：状态文字/排序/成员分组/胶囊计数/引用解析/面板种类元数据 | 大部分 UI 文件 | 部分保留：`STATUS_LABEL/ORDER`、`groupMembers`、`pillCounts`、`trayList`、`parseActorRefs` 改名留用；`initialState/materialize/settleStreams`、`contextUsageOf`、`panelScope`（读 fixtures）删 |
| `model/fixtures.ts`、`model/panel-fixtures.ts` | 158、201 | 假数据 | selectors、store、mock-views | 删 |
| `tabs/SpaceTabBar.tsx` | 103 | 标签栏（协调 Agent 固定最左） | `lazy-pages.tsx:29` | 保留，接真实成员；打开标签时调 `markRead` 一类（「有结果」状态靠它） |
| `tabs/SpaceTabMenu.tsx`、`tabs/use-tab-overflow.ts` | 73、87 | 溢出菜单、溢出测量 | SpaceTabBar | 保留 |
| `thread/SpaceThread.tsx` | 35 | 对话区外壳：协调/成员/空白切换 | SpaceWorkbench | 换：对话主体换成现有消息组件（第 4 节），外壳只剩「选哪条会话」 |
| `thread/CoordinatorThread.tsx`、`ActorThread.tsx` | 53、21 | 演示对话渲染 | SpaceThread | 删 |
| `thread/ActorBlocks.tsx` | 80 | 演示的块（task/done/brief/line/sync/approval） | 上两个 | 删 |
| `thread/StreamingText.tsx` | 31 | 演示的打字机 | CoordinatorThread | 删（与「运行时不做打字机」约定冲突） |
| `thread/ThreadColumn.tsx`、`thread/use-stick-to-bottom.ts` | 10、30 | 阅读列、贴底 | thread/* | 删：现成的 `C/conversation/use-stick-to-bottom.ts` 与 `ConversationView` 的列样式重复 |
| `thread/ActorHeader.tsx` | 51 | 成员对话头：名字、状态、局部标记 | ActorThread | 改：保留，加「留下」常驻按钮（局部时，B15）；文案只显示 Agent 自己的名字 |
| `thread/KeepActorCard.tsx` | 63 | 「留下」卡片 | CoordinatorThread | 保留，接 `keep-suggested` 事件 + `agents.promote` |
| `thread/ActorRef.tsx` | 32 | 文字里的引用胶囊 | ActorBlocks、StreamingText | 改：保留；要进真实消息的话需要接到 Markdown 渲染（现 `MarkdownProse` 不认），先确认是否要做 |
| `thread/SpaceBlank.tsx` | 41 | 空 Space 页 | SpaceThread | 保留，文案跟用词改 |
| `thread/StatusDot.tsx` | 15 | 成员状态点 | SpaceTabBar、ActorHeader | 保留；新增「已停下」「停住」两态（清单第 4 节） |
| `panel/ActorGroups.tsx` | 140 | 成员按状态分组列表 + 翻转动画 | SpaceRightPanel | 改：成为「成员」标签；加「加成员/移出」；去 Actor 称呼 |
| `panel/LibraryList.tsx` | 63 | 库文件列表 | SpaceRightPanel | 保留，接 `spaces.library` |
| `panel/MemoryList.tsx` | 58 | Space 记忆 | SpaceRightPanel | 删（B10） |
| `panel/mock-views/*`（Context、Files、File、Review、Terminal 共 5 个） | 33/66/35/57/43 | 假文件/Review/终端/上下文面板 | SpaceRightPanel | 删，换成真的（第 6 节：直接复用 `ContextPanel`、`ReviewRenderView`、`SubagentsPanel`）；注意 `SpaceFileView.tsx` 用了 `C/right-panel/CodeRenderView`，真文件走现有「文件」标签 |
| `panel/SpaceObjectMenu.tsx` | 32 | 右栏「+」菜单 | `lazy-pages.tsx:26` | 改：菜单项换成新标签种类 |
| `panel/panel-kind-icons.tsx`、`panel/PanelEmpty.tsx` | 21、11 | 图标、空态 | 面板、菜单 | 保留 |
| `panel/use-flip-rows.ts` | 68 | 行重排翻转动画（纯 hook） | ActorGroups、`test/space-flip-rows.test.ts` | 保留 |
| `roster/ActorRoster.tsx` | 73 | 名册页 | SpaceWorkbench | 改：只列全局 Agent，接 `agents.list`；「在它下面新建会话」调新建会话（第 3 节） |
| `roster/ActorSoloChat.tsx` | 54 | 演示的一对一对话 | SpaceWorkbench | 删：一对一对话是真会话，走 `view === "chat"` |

## 2. 普通会话列表（左栏）

| 问题 | 位置 | 说明 |
| --- | --- | --- |
| 组件链 | `C/Sidebar.tsx` → `C/sidebar/SidebarSessions.tsx`（253 行）→ `WorkspaceSection.tsx` / `SidebarTimeView.tsx` → `SessionList.tsx` → `SessionRow.tsx`（393 行） | |
| 数据从哪来 | `R/App.tsx:185`（`sessions` state）← `readSidebarSessions`（`:196-`）← `sessionsApi.listPage()`（`R/api/sessions.ts:10` 的 `domainApi("sessions")`）；`App.tsx:516-527` `visibleSessions`（只滤隐藏工作区）；经 props `WorkbenchLayout → Sidebar → SidebarSessions` 传入，分页状态走 `R/session/SessionBrowseContext.tsx`（`Sidebar.tsx:57`） | 没有单独的 `use-sessions` hook，列表在 App 里 |
| 行渲染 | `SessionRow.tsx:259-265`：`marker 16px | title | end`，marker 列里只有一个状态点按钮；`:288` 标题；`:290` 主机名；`:292` 侧边对话数 | 规范：行高 30px、grid `marker 16px | title 1fr | end auto`（左栏规范「会话行」） |
| 已有的「不进列表」先例 | `SidebarSessions.tsx:76-77`：`!session.sideChatParentId` 过滤；`SH/session-list-page.ts:39` 和 `M/runtime-v2/fixed-renderer-ipc.ts:134` 在 main 就排除 | |

要加的三件事：

| 要加 | 改哪里 | 备注 |
| --- | --- | --- |
| 行首头像（属于哪个 Agent） | `SessionRow.tsx:262-264` marker 列；数据是 `session.ownerAgentId`（已在类型里）；头像复用 `S/avatar/ActorAvatar.tsx`（需要由 `ownerAgentId` 取名册里的 Agent，要么 `agents.list` 在顶层缓存一份用 Context 下发，要么 `SessionListItem` 再带一个展示用 `ownerAgentName`——后者要后端配合） | marker 是 16px，状态点要保留（左栏规范：「左侧 marker（唯一状态点）」），头像放哪要 demo 定：状态点 + 头像并排会破 16px 列；规范里行首只有一个标记，是个冲突点 |
| Space 会话不进普通列表 | **main 和共享层已做**（上表）。渲染层只需要把 `SessionListItem.space` 带上，不用再滤；可在 `SidebarSessions.tsx:76-77` 加 `!session.space` 当第二道保险（便宜） | 手机端/网页端 `apps/web/src/pages/sessions` 共用同一份 `session-list-page`，自动排除 |
| 会话里长出局部 Agent | 会话长出来后 `ownerAgentId` 变化，列表项会带上；需要：① 行头像随之出现；② 会话内通知用户——这在消息区（第 4 节）和 `KeepActorCard` 复用；③ 「留下」入口放会话头/右栏。列表刷新靠 `harnessEvolutionChanged` 一类事件或 App 重读（`readSidebarSessions().then(setSessions)` 已在多处调用，如 `App.tsx:855`），需要确认后端是否推变化 | 依赖后端事件，见风险 |

一对一对话行：现 `S/SpaceSidebarSection.tsx:130 SpaceSoloChatRows` 经 `SidebarSessions` 的 `leading`（`:45`、`:161`）插到列表最前；新设计里它们是真会话、出现在工作区列表里（清单第 5 节「一对一对话」），所以 `leading` 这个口子可以删。

## 3. 新建会话流程

| 步骤 | 位置 | 说明 |
| --- | --- | --- |
| 入口 1：侧栏主按钮 | `C/Sidebar.tsx:83-91`（⌘N 标注，`handleNewAgent()` 无参，`:64-67`） | |
| 入口 2：工作区文件夹的 `+` | `C/sidebar/WorkspaceSection.tsx:142`（`onNewSession({ hostId, workspaceId, workspaceRoot })`） | |
| 入口 3：添加工作区后 | `App.tsx:1135`（`handleCreateSession({ workspaceRoot })`） | |
| 入参类型 | `R/session/session-actions-context.tsx:5-12` `NewSessionInput`（`runLocation/branch/hostId/workspaceId/workspaceRoot/agentForm`） | **加 `agentId?: string`** |
| 实际是草稿 | `App.tsx:1112-1122` `handleCreateSession`：只 `setActiveSessionId(null)`、写草稿 composer 状态、选工作区；**不建会话**（`:1111` 注释：首次发送才建） | 选 Agent 的状态要和工作区选择一样挂在草稿上：放 App 的 state，或 `SessionLocalStore` 的 `DRAFT_COMPOSER_KEY`（`App.tsx:94`） |
| 真正建会话 | 首次发送 → `createSessionGateway`（`App.tsx:905-906`、`R/session/session-gateway.ts:24,80`）→ `createSessionForInput`（`App.tsx:836-858`）→ `sessionsApi.create({...})`（`:839`，字段逐个 spread） | 这里加 `...(input.agentId ? { agentId } : {})`；草稿里的 agentId 要在 gateway 调 `createSession` 时带上（`session-gateway.ts:80`） |
| 共享契约 | `SH/ipc/sessions.ts:71-83` `SessionCreateInput`；`SH/desktop-bridge/contract.ts:120` | 加 `agentId?: string`（可用 `SessionOwnershipInput["agentId"]`，`SH/space/common.ts:41`；`space` 不给界面用） |
| guard | `M/ipc/guards.ts:225-232` | `optionalShape` 里加 `agentId: "string?"`，补合法/非法用例到 `M/test/ipc-guards.test.ts` |
| main handler | `M/runtime-v2/fixed-renderer-ipc.ts:159-167`：`registry.createSession(undefined, root, agentForm, worktree)` | 没有传 agentId 的位置，要看 registry 接口（清单第 2 节说「只接受全局的」，这里要用 `RosterService` 校验） |
| mock | `R/mock/handlers.ts:168`（`sessions:` 块，create 在同块内）+ `mock-db.ts` | 种子会话要有 `ownerAgentId` |
| 选择器 UI | 放在 Composer 附近或「新建会话」按钮旁，还没 demo（清单第 8 节第 4 条），先不定文件 | `Composer` 的工作区/分支选择在 `C/composer/RunTargetRow.tsx`，是同类先例 |

## 4. 中间消息区

| 问题 | 位置 |
| --- | --- |
| 入口 | `C/ConversationView.tsx`（482 行）；消息 `C/conversation/TurnView.tsx` → `render-message.tsx`；块组件在 `C/messages/*` |
| 时间线/工具调用 | `TurnView.tsx`、`C/messages/ToolActivityGroup.tsx`、`ToolLogLine.tsx`、`BashRunBlock.tsx`、`FileDiffBlock.tsx` 等 |
| 审批卡 | `C/messages/ApprovalParts.tsx`（内联在消息里，不是托盘；`:20` 有 `approval-tray` 类是卡片内的容器，不是 Space 的托盘）、`PluginEditApproval.tsx`、`BrowserApprovalBlock.tsx` |
| 子智能体「来信卡片」 | `C/messages/SubagentMessageCard.tsx:24`（头部 + 正文，`BODY_CLASS` `:15`；入参 `BackgroundNoticeMessage`，身份是 `message.taskId`）；调用点 `C/conversation/TurnView.tsx:75`、`render-message.tsx:169`；判定 `C/conversation/turns.ts:142`（`taskKind === "agent_message"`） |
| 会话读取（当前会话） | 三个 Context，都是**单会话**的：`R/session/active-session-context.tsx`（运行状态、onSend/onAbort）、`R/session/transcript-context.tsx`（`useTranscriptMessages`/`useTranscriptSelect`）、`R/session/SessionProjectionContext.tsx`（cell/overlay/bridge）；由 `App.tsx:1662-1679` 的 `AppProviders` + `SessionTranscriptProvider sessionId={selectedSessionId}` 提供 |
| 底层 hook | `R/session/use-session-transcript.ts`（`useSessionTranscript(runtime, sessionId, …)`，durable + live + 本地块合并成消息序列）；`R/session/session-store.ts`（`useChatSessionRecord`、cell 保留 `SESSION_CELL_RETAIN_LIMIT = 5`，`:9`） |

**Space 每个标签是一条会话，怎么复用（两条路，建议 A）：**

| 方案 | 做法 | 优缺点 |
| --- | --- | --- |
| A（建议） | 写一个 `SpaceSessionView`，照 `SideChatView`（`C/right-panel/side-chat/SideChatView.tsx:50-206`）：外包 `SessionProjectionScope sessionId`（`:57`），`useSessionTranscript(runtime, sessionId)`（`:68`），`retain(sessionId)` 保住 cell（`:71`），`markRead`（`:75`），`useSessionDrafts`（`:93`），`TurnView` + `groupMessagesIntoTurns` + `PinnedTurnPrompt` + `useStickToBottom`，下面 `Composer` | 多条会话可同时挂载，不碰 App 的「当前会话」；代价：要把 `SideChatRuntimeValue`（`side-chat-runtime.ts:13-37`，`send/abort/setMode/markRead/retain/rename`）泛化成「按会话 id 的运行时」，名字别再叫 sideChat；`ConversationView` 里的轨迹视图、回复批注、编辑重发等不会自动带上，要的话逐个接 |
| B | Space 标签切换时调 `setActiveSessionId`（`App.tsx:287`）并直接渲染 `ConversationView` | 全功能（轨迹、批注、重发、Review）都有；代价：标签切换等于切会话，`App.tsx` 里的 `selectedSessionId` 要暴露给 Space，侧栏会话选中态、`useSessionHistory` 前进后退都会被污染，`WorkbenchLayout.tsx:98-100` 的右栏双绑定更乱 |

「来信卡片」借结构：`SubagentMessageCard` 的数据绑 `BackgroundNoticeMessage`（子智能体 id、`useSubagentStatus`，`:25`），Space 的 Agent 间消息要用自己的类型（清单第 7 节末），建议把头部/正文/折叠抽成无数据依赖的展示组件再两边各自传数据。

## 5. 输入区

| 部件 | 位置 | 数据来源 |
| --- | --- | --- |
| Composer 本体 | `C/Composer.tsx`（509 行，`memo`，props 在 `:70-`）；子部件在 `C/composer/*` | 会话页用 `C/conversation/ConversationComposerSlot.tsx`（`:38-`）从 Context 取：`useActiveSession`（流式/abort/onSend）、`useComposerContext`（草稿、模型、模式、队列）、`useRunTargetContext`（工作区/运行目标）；Space 或标签页没有这些 Context，要像 `SideChatView:93-` 那样自己传 props |
| 状态行/状态胶囊 | `C/composer/ComposerStatusRow.tsx:75`；`Composer` 的 `statusRow` 属性可整行替换（`Composer.tsx:431`，`SpaceComposer` 已在用）；`ComposerStatsPills`（`ComposerStatusRow.tsx:105`） | 统计来自 `composer-stats.ts:32-50`，读投影快照 `snapshot.activity`（含 `timing`）；所以 Space 标签只要有 `SessionProjectionScope` 就有 |
| 审批 | 会话内是**消息里的卡片**（`ApprovalParts.tsx`），不是托盘。Space 的托盘（`S/dock/ApprovalTray.tsx`）是新东西：数据 `approvalsApi.listPending({ sessionId })`（`R/api/approvals.ts`；`App.tsx:417-425` 已逐会话读）+ 提交 `approvalsApi.submit`（`ApprovalParts.tsx:73`）；会话状态里的 `waiting_approval` 在 `App.tsx:1348-` `sessionStatuses`。托盘的批准/拒绝可抽 `ApprovalParts` 里的提交逻辑复用 | 后端「成员状态」由后端算好推来（清单第 4 节），托盘列表项来自 `spaces.board`/成员状态 + `listPending` |
| 模型选择胶囊 | `C/composer/ModelPicker.tsx`，`Composer.tsx:133-` 的 `useComposerModel`，`ComposerToolbar.tsx:152` 渲染；`models`、`defaultModelId`、`selectedModelId` 经 props | App 提供：`composer-context.tsx` 的 `models`/`onSelectedModelChange`。Space「成员的设置：改模型」是改 Agent 配置（`agents.update`），和输入框的会话级选择是两件事，别混 |
| 权限控件 | `permissionControl` 属性；`C/workbench/PermissionModeControl.tsx`（`sessionId`、`mode`），`WorkbenchLayout.tsx:254-261` | 协调 Agent 现在也能动手（清单 D31 要改），状态行里权限要有 |

## 6. 右侧面板

| 问题 | 位置 |
| --- | --- |
| 标签类型 | `C/right-panel/RightPanelContext.tsx:28-44`：`RightPanelTab` 是 `{ id } & (kind 联合)`，现有 kind：`image`/`text`/`subagents`/`backgroundTasks`/`context`/`docs`/`review`/`turnReview`/`sideChat`（行 29-43），`RightPanelTabKind`（`:50`） |
| 状态 | `RightPanelProvider`（`:178`，挂在 `R/app/providers.tsx:47`）：`tabs`、`activeTabId`、`openTab`（`:251`）、`replaceTab`（`:268`）；**一个全局列表**，`sideChat` 靠 `parentSessionId` 过滤（`RightPanel.tsx:102-104` `isVisibleTab`） |
| 渲染分发 | `C/RightPanel.tsx:184-212` `RightPanelBody`：`tab.kind` → 组件；`:118-130` 开发/Agent 面板的可用性；`:132-` `RightPanelTabs` |
| 启动页 | `RightPanel.tsx:222-` `RightPanelLauncher`（`items.push({id,label,description,icon,onClick})`）；`C/right-panel/RightPanelLauncherList.tsx` |
| 「+」菜单 | `C/right-panel/RightPanelObjectMenu.tsx`（侧边对话、子 Agent、后台任务、MD 文档、改动、上下文） |
| 子 Agent 面板 | `RightPanel.tsx:186`：`SubagentsPanel`（`lazy-pages.tsx:15`），按 `sessionId` 取 |
| 现有 Review/上下文 | `RightPanel.tsx:190-198`（`ReviewRenderView`，需要 `workspaceRoot`、`sessionId`）、`:216`（`ContextPanel`，需要 `contextState`、`contextRevision`、`sessionId`、`workspaceRoot`） |
| Space 现状 | **另起一套**：`S/SpaceRightPanel.tsx`（用 `RightPanelTabStrip` 外壳 + demo store 的 `panel.tabs`），`WorkbenchLayout.tsx:370` 二选一；开关用 `useSpacePanelBinding` |

怎么加「动态/看板/成员/库」：

1. 不往 `RightPanelTab` 联合里加（它是单会话视角，`RightPanelProvider` 全局唯一）；继续用 `S/SpaceRightPanel.tsx` 的独立外壳，标签状态放 Space store（按上下文分别记：协调/某成员），这是现状已有的结构（`panelFor`、`panelKey`）。
2. 新增 kind 就是 `S/model/types.ts` 的 `PanelKind` 加四个值 + `selectors.ts` 的 `PANEL_KIND_META`/`COORD_PANEL_KINDS`/`SESSION_PANEL_KINDS`（`:137-166`）+ `SpaceRightPanel` 的 `switch` + `panel-kind-icons.tsx`。
3. 协调 Agent 的右栏要像普通会话（清单第 6 节 D14/D25）：Review/上下文/子智能体直接调现有 `ReviewRenderView`、`ContextPanel`、`SubagentsPanel`，传该标签那条会话的 `sessionId` 和它的 `workspaceRoot`；不要再用 `mock-views`。`ContextPanel` 需要 `contextState`（来自投影，`WorkbenchLayout.tsx:106`）：在 Space 里要用该会话自己的 `SessionProjectionScope` 包住再取。
4. 宽度/浮层：`usePanelLayout`（`C/workbench/use-panel-layout.ts`）已接收「{isOpen, openPanel, closePanel}」三件套（`WorkbenchLayout.tsx:98-100`），新标签不用动布局。

## 7. 「Harness 自进化」页和统计

| 项 | 位置 | 说明 |
| --- | --- | --- |
| 自进化页入口 | 侧栏 `C/Sidebar.tsx:105-115`；`view === "evolution"`（`WorkbenchLayout.tsx:274-281`）；组件 `C/harness-evolution/HarnessEvolutionPage.tsx`（143 行） | 子组件 `EvolutionPending.tsx`、`EvolutionHistory.tsx`、`EvolutionDetail.tsx`、`EvolutionRunCard.tsx`、`EvolutionSettingsDialog.tsx` |
| api | `R/api/harness-evolution.ts` = `domainApi("harnessEvolution")`；契约 `SH/desktop-bridge/contract.ts:157-173`；事件 `eventsApi.harnessEvolutionChanged`（`contract.ts:279`） | |
| 数据 hook | `C/harness-evolution/use-harness-evolution.ts:21`（`overview()` + `listEdits()`）、`:51`（`history()`）、`:28/:60`（订阅变化） | |
| 契约现状 | `listEdits: invoke<void, …>`、`history: invoke<void, …>`（`contract.ts:160,167`）**入参是 void**，没法传筛选；但共享服务类型已有 `listEdits(filter?: EvolutionAgentFilter)`、`history(filter?)`（`SH/harness-evolution.ts:165,175`），`EvolutionEditSummary.agentId/agentName`（`:80-82`）、`EvolutionHistoryEntry.agentId`（`:134`）已有 | 要改契约入参为 `EvolutionAgentFilter`，改 guard、main 注册、mock（`R/mock/harness-evolution-fixture.ts` 321 行） |
| 加 Agent 筛选改哪里 | 页面 `HarnessEvolutionPage.tsx` 的头部（`useState<PageView>` 在 `:27`）加一个下拉；hook 两处 `listEdits(...)`/`history(...)` 传 filter；`evolution-model.ts`（366 行，`splitEdits`/`pendingRows`）按 `agentId` 分组或加标签 | |
| 「普通会话长出 Agent」 | 新 Agent 的修改没有 `agentName`，批准时用户给名字（`EvolutionDecideInput.agentName`，`SH/harness-evolution.ts:106`）。`EvolutionPending.tsx`/`EvolutionDetail.tsx` 的批准按钮要加一个名字输入 | |
| 统计 | 在**设置页**里，不是侧栏页：`C/settings/SettingsPage.tsx:232-233`（`case "harnessStats"` → `C/harness-stats/HarnessStatsPage.tsx`）；筛选条 `C/harness-stats/HarnessStatsFilters.tsx`（`filter` 对象，`DEFAULT_HARNESS_STATS_FILTER` `:7`）；hook `use-harness-stats.ts`（`harnessStatsApi.query` `:150`，`getStatus` `:219`） | 共享 `HarnessStatsFilter.agentId` 已有（`SH/harness-stats.ts:32`），含取值 `HARNESS_STATS_BASE_AGENT = "main"`（`:36`） |
| 加 Agent 筛选改哪里 | `HarnessStatsFilters.tsx` 加一个 `SettingsSelect`（同 `:30-40` 现有的模式/模型/版本下拉写法）；选项来源：`HarnessStatsOptions`（`SH/harness-stats.ts:81-86`）**没有 agents 列表**，两个办法：并入 `options` 查询结果（要后端改）或前端从 `agents.list` 取（名册已有，更省事）；`use-harness-stats.ts` 把 `agentId` 放进查询键（`queryFilter`） | |

## 8. 设置页

| 项 | 位置 |
| --- | --- |
| 结构 | `C/settings/SettingsPage.tsx`（241 行，整页接管，不渲染三栏）= `SettingsNav` + 内容；内容按 `section` 的 `switch`（`:173-239`，`case "hosts" … "update"`）；每页用 `PageShell`（`SettingsPrimitives.tsx:37`）或自带 `PageHeader` |
| 导航表 | `C/settings/SettingsNav.tsx:4-16` `SettingsSectionId` 联合；`:20-58` `SETTINGS_GROUPS`（偏好/能力/活动/系统，每项 `{id,label,icon}`） |
| 状态 | 当前节记在 `WorkbenchLayout.tsx:113`（`settingsSection`），`initialSection` 传入；`devStartSettingsSection()` 开发直达 |
| 行/分组原语 | `SettingsPrimitives.tsx`：`SettingGroup`（`:150`）、`SettingRow`（`:212`）、`SettingLinkRow`（`:253`）、`SettingEditor`（`:322`）、`Toggle`（`:574`）、`SettingsInput`（`:550`）、`SettingsSelect`（`:616`） |
| 加一页的步骤 | ① `SettingsSectionId` 加值；② `SETTINGS_GROUPS` 加一项；③ `SettingsPage.tsx` 的 `switch` 加 `case`；④ 页面组件放 `C/settings/sections/` 或新建子目录；⑤ 数据走新的 `R/api/<域>.ts` |
| 来源账号放设置的话 | 「密钥只进不出」已有先例：`SearchSettings.tsx`、`SpeechSettingsSection.tsx`、`sections/MediaDefaultsSection.tsx`（`hasApiKey` 写法）和 `SettingsPage.tsx:72` 的 `saveProviderKey/clearProviderKey`（`use-settings.ts`）；主机连接页 `HostConnectionsSettings.tsx` 是「列表 + 增删改」的先例。契约要走 `subscriptions.accounts.list/save/delete`（清单第 2 节），guard 里别返回密钥 |
| 该放哪还没定 | 清单第 8 节第 3 条：订阅设置放 Space 设置还是全局设置页，等 demo；两处都放的话，账号管理放全局设置、订阅放 Space |

## 9. api 层、mock、状态约定

| 项 | 位置/规则 |
| --- | --- |
| api 层 | `R/api/<域>.ts`，每个域一个文件：`export const <域>Api = domainApi("<域>")`（例 `R/api/harness-stats.ts`、`approvals.ts`）；`R/api/bridge.ts:3-37`：`getBridge`（只允许 api/、`main.tsx`、`bridge-bootstrap.ts`、mock、test 用）、`domainApi` 调用时才取 bridge。`api/sessions.ts` 另含投影函数（`createSession`、`getSession` 等）。**新增 `agents`、`spaces`、`subscriptions` 三个文件**，同时契约里加同名域 |
| 事件 | `R/api/events.ts` = `domainApi("events")`（`eventsApi.xxx(listener) => unsubscribe`）；契约 `SH/desktop-bridge/contract.ts` 里 `events:` 块（`:279` 一带）；Space 观察事件（清单第 3 节）要加 `events.spaceEvent` 或 `spaces.observe` 的事件成员；`R/api/live-events.ts` 是会话流事件的另一条线 |
| mock | `R/mock/handlers.ts`（309 行）默认实现，`sessions:` 块 `:167-`，`harnessStats` 行 `:211`；`mock/mock-db.ts`（381 行）内存表；`mock/scenarios/index.ts:23-48` 的 `MockScenario` 联合 + `:49-75` `MOCK_SCENARIOS` + `isMockScenario`（`:77`）；种子在 `mock/scenarios/*.ts`，时间戳固定（`seed.ts`）。**新场景：** 加 `space` 场景（成员各状态、看板、订阅、来信、局部 Agent），并同步 `docs/FRONTEND_VERIFICATION.md` 场景表 |
| 状态管理 | 不引入状态库。新 store = 带 `subscribe` 的小对象 + `useSyncExternalStore`；现有 `ClientSessionStore`（`@actspace/client/sessions`）、`LiveRunStore`、`SessionLocalStore`（`R/session/session-local-store.ts`）、`sidebarViewStore`（`C/sidebar/sidebar-view-store.ts`，90 行，localStorage 持久化）都是这个形状；上下文用 `createContext` + `useShallowStable`（`R/hooks/useShallowStable.ts`）稳住引用（`App.tsx:1620-1623`） |
| 会话数据三类归属 | 持久化 → `ClientSessionStore` cell；运行中 → `LiveRunStore`/`TaskQueueStore`；仅本机的按会话状态 → `SessionLocalStore`。Space 的成员状态、看板、消息流水是后端算的，属于新的第四类（Space store），不要塞进会话 cell |
| `App.tsx` 体量 | 1681 行（超过 500 行的拆分线很多）。Space 的状态不要放进 `App.tsx`，只在必要处加几个口子（`handleCreateSession` 带 agentId、`createSessionForInput`、运行时 Context） |

## 10. 前端规范里和这次相关的硬规则

### 10.1 `front-新功能开发清单.md`

1. 第 1 节 UI 自检 11 条交付前逐条对：浅/深/480px 都看；字号只用 `text-act-*`；每行灰色小字问「删掉会选错吗」；状态=文字或图标其一加颜色；空/零/未知按固定写法。
2. 按钮/弹层/菜单/Tooltip 只用 `C/ui/` 原语（`Button`/`IconButton`/`Dialog`/`Menu`），不写 `createPortal`、`role="dialog"`、自己监听 Escape；纯图标按钮必须有 `label`（`check:frontend-tokens`）。
3. 颜色只用语义类，不写 `#hex`/`rgba()`；间距走 4px 刻度，不写 `p-[7px]`；图标用 lucide 规范名，业务组件不传 `strokeWidth`。
4. 文件放 `R/components/<区域>/`，不建 `features/`；入口文件目标 ≤400 行，**任何单文件超 500 行必须拆**（纯函数拆 `.ts` 并写单测，有状态拆 `use-*.ts`）。
5. 状态：不引入状态库，新 store 是带 `subscribe` 的小对象 + `useSyncExternalStore`；当前会话/动作/输入框从 Context 读；流式/每帧/每个实时事件经过的代码，工作量不能随会话长度增长（Space 的实时事件推送属于这一类，先给完整现状再只推变化）。
6. 组件、hook、store 只 import `R/api/<域>`，不碰 `window.actspace`/`getBridge()`（`check:renderer-bridge`）；新增 IPC 按七步走；不写 bridge 存在检查和「当前环境不支持」降级。
7. 提交前跑：`typecheck`、`test`、`check:frontend-tokens`、`check:frontend-theme`、`check:renderer-bridge`、`check:ipc-channels`（改了 IPC 时）、`check:current-docs`（改了 docs 时）。

### 10.2 `front-preload-bridge与mock规范.md`

1. 契约是唯一事实来源：`SH/desktop-bridge/contract.ts` 的 `desktopBridgeContract` 按业务域分组；channel 字符串只来自 shared 常量表，契约里不写字面量（§2）。
2. 新增 IPC 七步：channel 常量 → 契约成员 → main `ipc.handle(contract.域.成员, …)` → `IPC_INPUT_GUARDS`（漏登记启动时抛 `Missing IPC input guard`，要补合法+非法用例）→ `mock/handlers.ts` → `<域>Api.成员` → `check:ipc-channels`（§4）。新域要同时新增 `R/api/<域>.ts`。
3. 契约五种 spec：`invoke`、`invokeWithDefault`、`event`、`send`、`local`（§2）；事件统一放 `events` 域。
4. guard 只检查类型和形状，不做业务判断；可选字段放行 `null`；handler 把入参整体 spread 进持久化数据时要拒绝未知键（§5）；密钥/路径类入参另按 SECURITY 走 `workspace-access`。
5. mock 三层合并（默认实现 ← 场景覆盖 ← 调用方覆盖），没有实现的成员调用 reject，不静默返回空；场景只写种子数据、时间戳固定；新场景加进 `MockScenario` 并更新验证文档场景表（§7）。
6. 测试用 `setupBridge`/`overrideBridge`，不直接给 `window.actspace` 赋值（§8）。

### 10.3 `front-工作台布局与面板交互规范.md`

1. 中间聊天区最小 560px，右栏默认 390/最小 320，`< 880px` 进紧凑布局，左右面板变覆盖层且互斥（宽度表、紧凑布局）；Space 也要过 480/820/1120/1440 四个宽度。
2. `WindowChromeBar` 是 44px 的固定浮层：所有作为 `SplitView.main` 的页面根容器必须 `padding-top: var(--window-chrome-strip-height)`（`SpaceWorkbench` 已做）；不通过改 chrome 的 `z-index`/`pointer-events` 避让。
3. 顶部栏：中列放页面标题/标签，右列只放对象菜单和右栏开关，对象菜单与右栏开关只属于右栏；Trajectory 不是右侧对象标签。
4. 右栏标签是普通对象标签，不替换 `SplitView.main`，不改聊天滚动、Composer 草稿和布局偏好；重开右栏恢复上次宽度。
5. 扩展页是先例：独立主区视图、保留会话侧栏、隐藏右栏开关和前进后退按钮、窄屏选入口自动关侧栏覆盖层。Space/名册页同理。
6. 右栏 Review 响应式量**容器自身宽度**，不用窗口宽度；弹层必须 portal 到顶层。

### 10.4 `front-左侧会话栏规范.md`

1. 会话行高 30px、grid `marker 16px | title 1fr | end auto`、gap 6px，不做卡片；标题 13px/500；marker 列只有一个状态点（空闲不显示、运行转圈、待审批 warning 呼吸点、失败 danger、跑完未看 success）。**行首头像要放进这条规则，需要出 demo 定。**
2. 带 `sideChatParentId` 的会话不进侧栏（后端 `listPage` 也排除），主会话行显示 GitFork + 数量；这是「不进普通列表」的先例，Space 会话同理已在后端排除。
3. 主入口顺序：新建会话 → 扩展 → Harness 自进化，选中态中性高亮、共用 hover/active；分区标题共用 `SidebarSectionHeader`（12px/500/faint，点标题折叠，状态存 `localStorage` 的 `actspace.sidebar.view.v1`）。
4. 会话列表走 `sessions.listPage`，分页按组（每组先 5 条，运行中/待审批/当前会话不占名额）；已归档不在 `listPage` 返回里，筛选「全部」时才 `sessions.list({ archived: true })`。
5. 右键菜单/工作区菜单用 renderer 内的 `ContextMenu` 轻量浮层，不用 Electron 原生菜单；归档当前会话禁用。
6. 静止时只有标题和时间，个性放微交互，不靠常驻装饰（头像常驻要谨慎）。

## 11. 风险与待定

| 风险 | 说明 | 建议 |
| --- | --- | --- |
| R1 `WorkbenchLayout.tsx` 超限 | 现 489 行，Space 所有分支（`:31-34,82-100,264-265,300,367,370,386,418-419,434,470-476,484`）都在里面，真实化后只增不减 | 先把 Space 相关的 hooks 和三处插槽抽到 `workbench/use-space-chrome.ts` 一类，再接数据 |
| R2 `S/` 重写的测试面 | 9 个 `test/space-*.test.*` 全部绑 demo store/fixtures，会大面积失效 | 按模块一对一重写，保留 `space-flip-rows`、`space-avatar-assets` 两个纯函数测试 |
| R3 左栏行首头像 vs 唯一 marker | 左栏规范只有一个 marker，头像并进来要改规范 | 出 demo 定，改规范文档同轮完成 |
| R4 会话视图复用方案 | 方案 A（`SideChatView` 式）缺轨迹/批注/编辑重发；方案 B 污染 App 当前会话 | 建议 A，缺的功能 V1 不进或逐个接；泛化 `SideChatRuntimeValue` 要同时改 side-chat 的调用方 |
| R5 契约缺口 | 三个新域 + `sessions.create.agentId` + evolution `listEdits/history` 入参 + 可能的统计 options 加 agents，一共约 25+ 个 IPC，每个七步 | 先出契约清单批量加；guard 用 `shape` 一次写完 |
| R6 实时事件 | `spaces.observe` 事件（`member-status` 等）经过每个事件的渲染路径，要「先给全量再只推变化」，列表别每次整表重渲 | 参考 `useProjectionSelect` 的选择器订阅；成员行 `memo`；`use-flip-rows` 已有 |
| R7 `ActorRef` 引用胶囊进真实消息 | 真实消息走 `MarkdownProse`，不认 `@Agent` 引用 | 清单第 7 节说保留「引用胶囊」，是否要在真实消息里渲染，需确认；若要，扩展 `C/messages/markdown/` 的行内渲染，不要在 `S/` 里再拼 |
| R8 双头像体系 | `S/avatar/ActorAvatar`（名册图/小球/Space 图）与 `C/messages/AgentIdentity.tsx` 的 `AgentAvatar`（子智能体 id 哈希取 companion 图）是两套，都用 `assets/subagents/companion-*` | Agent 名册头像用前者；子智能体卡片保持后者；两者图片资源共享，不要再复制 |
| R9 入口策略待定 | 记忆里「Host 侧入口策略」未定（本地 Space 在没有 Host 时是否可用），影响 `useSpacePanelBinding` 和 `lazy-pages` 去掉开关的方式 | 先保留一个运行时开关位，等用户定 |
| R10 `webapp`/手机端 | `apps/web` 共用 `session-list-page`，Space 会话被排除，但 `ownerAgentId` 会出现在它的列表项里；V1 不做 Space | 不用改，只确认不会显示异常 |
