# 子 Agent、后台任务与侧边对话规范

右侧面板里三类「会话派生出来的对象」：子 Agent 面板、后台任务面板、侧边对话。面板外壳、Tab 与对象启动页见[右侧面板与文件渲染规范](front-右侧面板与文件渲染规范.md)；全局的文案、状态表达、token 与组件规则见前端必读规范，这里只写这三类面板自己的规则。运行时语义见[子智能体运行时](../collaboration/agent-subagent-runtime.md)、[后台任务](../collaboration/agent-background-tasks.md)、[侧边对话设计](../collaboration/side-chat-design.md)。

代码：`apps/desktop/src/renderer/components/right-panel/{SubagentsPanel,BackgroundTasksPanel}.tsx`、`right-panel/side-chat/`；状态文字与头像在 `components/messages/AgentIdentity.tsx`。

**头像按派出顺序取**（2026-12-05）：子智能体在主会话里第几个派出，就用第几号角色图。第 1 个用 1 号，第 2 个用 2 号……一共 21 张（`AGENT_AVATAR_COUNT`），第 22 个回到 1 号。序号是主会话 journal 里 `subagent/spawned` 的先后（`SubagentView.ordinal`，从 1 起），不另存，老会话也能算出来。派发卡片、来信卡片、子 Agent 面板都读这个序号，同一个子智能体三处是同一张图。来信通知自己带序号；老通知没带的，用同一会话里同 `agentId` 的派发卡片的序号；都取不到时才按 id 哈希。名册 Agent 的头像另算，见 [Agent 与名册](../多智能体协作/agent-space-V1-02-Agent与名册.md)。

Space 里的成员对话和协调 Agent 对话复用侧边对话的运行时（`useSideChatRuntime()`），子 Agent 面板作为 Space 右栏的会话面板之一，跟着当前标签的会话走；Space 的成员不是子 Agent，两者不混。

## 1. 入口与 Tab

| 面板 | Tab | 入口 |
|---|---|---|
| 子 Agent | id `subagents`，标题「子 Agent」，按当前会话隔离 | 对象启动页、对话里的子 Agent 卡片与通知行、轨迹详情的「查看轨迹」；本机与远端会话均有「+」菜单 |
| 后台任务 | id `background-tasks`，标题「后台任务」 | 对象启动页、消息里命令行的「后台」标签；本机与远端会话均有「+」菜单，远端另有命令通知行展开后的「打开后台任务」 |
| 侧边对话 | id `side-chat:<sessionId>`，每条一个 Tab | 对象启动页、「+」菜单、`/side` |

- 启动页的「子 Agent」「后台任务」入口读 `agentPanels`，没有会话时禁用。本机与远端会话的「+」菜单都按 `agentPanels` 显示这两项，按当前 `sessionId` 打开；聊天模式（`composerMode === "chat"`）不显示。「文档」「改动」读 `workspacePanels`，远端会话不显示。
- **远端完整 Agent 会话**通过 `sessions.panel` 取数据。桌面主进程缓存面板，收到变更时失效，运行中还有 5 秒兜底。Renderer 的列表刷新不等于每次发起 Host 请求。子会话页的远端读取至少间隔 1 秒。
- 远端 `agentPanelControls` 关闭。子 Agent 无停止按钮，详情只看对话。后台任务只读命令、环境、时间和状态，无输出卡和停止操作。Host 的 `childFacts` 可提供模型、Token 和运行中动态，当前不提供 `lastMessage`。
- 带定位的打开（`focus`）：子 Agent 用 `agentId + view（对话 / 轨迹）`，后台任务用 `taskId`；`revision` 每次点击递增，让已打开的 Tab 再次定位。列表还没到时先显示「正在加载…」，到了再选中；找不到时回到列表并说明（「找不到这个子智能体。」「找不到这条后台命令。应用重启前启动的命令不会出现在这里。」）。
- 本轮首次出现子 Agent 时自动打开「子 Agent」Tab，每个 turn 只开一次；用户关掉后不因后续更新再抢焦点。

## 2. 子 Agent 列表

按「运行中」「其他」分两组（「其他」含已中断、失败、已结束；没有「空闲」，老会话里空闲的子智能体显示为已结束）；空组不显示。组标题一行：左边组名，右边数量（`text-act-xs text-text-faint`）。组内没有外框和分隔线（套分组卡的话，分隔线顶到边框、悬停底色盖住圆角）：行自带 `rounded-act-md`，悬停才有 `bg-hover-overlay` 底色，与侧边栏会话行一致。

每个子 Agent 一行，三列：

- 左：28px 头像（`AgentAvatar`，按派出顺序取号，见开头）。
- 中：两行。上面是任务标题（`description`，单行截断，悬停看全文）；下面一句话（见 §2.2）：
  - 运行中优先显示近期来信，其次显示 `activity`（如「正在读取 · transaction.ts」）。两者都没有时，内置子智能体显示「正在思考」，外部引擎留空，见 §2.2。
  - 结束后：最终回复第一行（去掉 `**`、反引号和标题 / 列表标记，原样显示，不补文案），失败时用 `text-on-danger`；没有回复时不写这一行。
  - 这一行换内容时旧的上滑淡出、新的从下滑入（动画在 `components/messages/agent-activity.css`）；减少动态效果时直接替换。
- 右：两行，右对齐。上面是子会话累计 token（`18.4K tokens`），为 0 或没有数据时不显示；下面是「状态文字 · 耗时」。

运行中的行最右固定一格（28px）：平时显示绿色转圈，有近期来信时显示来信图标。只有 `agentPanelControls.enabled` 时，鼠标悬停或键盘聚焦才可见停止按钮（`IconButton` `variant="danger"` `shape="round"`，可读名称「停止 ‹描述›」，Tooltip「停止」），调用 `sessions.interruptSubagent({ sessionId, agentId })`：已转后台的走后台任务登记表的用户停止（模型下一步被告知是用户停的，不唤醒），同步等待中的直接中断。这一格宽度不变，切换时不挤动文字；按钮平时透明但仍在 Tab 顺序里。停止请求发出后只显示转圈；停止失败时列表顶部一行「停止失败：…」。

列表不显示类型、模型和「后台」标签。详情顶栏直接显示可用的模型名，悬停标题查看类型和后台标记，悬停模型名查看原始 ID。空列表写「此会话还没有子智能体。」，加载失败写「无法加载子智能体，请稍后重试。」。

### 2.1 主会话里的子智能体

子智能体在主会话里只有一种形象：一张单行卡片。派发时出一张，它发来消息时在消息到达的位置再出一张带正文的（来信卡片）。两种卡片的头部完全一样，状态跟着子智能体走。此刻在做什么只在右侧面板看（§2 第二行），对话里不显示。浏览器里用 `?mock=subagent-trajectory`、`?mock=background-tasks` 看。

**派发卡片**（`AgentRunBlock`）：

- 一行，高 34px，整张是按钮，点开右侧「子 Agent」并选中它；外观 `rounded-act-md border border-line bg-surface-subtle`，悬停 `border-line-strong bg-surface`。
- 从左到右：20px 头像（`AgentAvatar`）、任务标题（`description`，`flex-1` 单行截断，悬停看全文）、种类（通用 / 探索 / Fork / Codex / Claude Code，`text-act-xs text-text-faint`）、「后台」标签（只有后台运行时）、状态（`AgentStatus`：转圈「运行中」/ ✓「已完成」/ 「失败」/ 「已停止」，固定宽度；子智能体跑完就是终态，没有「空闲」）。
- 不显示模型名和最新动态：模型在右侧详情顶栏，动态在右侧列表第二行。失败时卡片的 `title` 悬停给出错误，状态文字为「失败」（`text-danger`）。

**结束不另出行**：子智能体一次激活结束时，结果只体现在卡片的状态上（转圈停下，变为已完成 / 失败 / 已停止）。这个子智能体在对话里的所有卡片（派发卡片和来信卡片）一起变。

- 收件箱里后台子智能体的完成通知（`task_notification`，通知类型 `taskKind: "subagent"`；老会话的 `subagent_notification` 同样处理）在会话视图里不显示。主会话运行中读到的直接跳过；唤醒空闲主会话的仍然开新的一轮（领取事件 `opensTurn` 不变），只是这一轮没有开头那一行，由 `groupMessagesIntoTurns` / Web `buildTurns` 处理。
- `send_message` 是一行工具行「发消息给 ‹描述›」，点描述打开该子智能体，展开看消息原文与结果。`list_subagent_models` 只显示标题「查看可选模型」，不带工具结果；失败时写「查看可选模型 · 失败」，原始报错收进展开项（所有通用工具行失败都这样，拒绝 `denied` 的中文说明仍在一行里）。这个工具没有参数，模型编的占位参数（DeepSeek 的 `_call`）在参数校验前直接丢掉，不再失败。`task_stop` 停的是子智能体时显示「停止 ‹描述›」一行（按任务 ID 认出子智能体）；停 Bash 仍是通用的任务行。

**来信卡片**（`agent_message`，`SubagentMessageCard`）：

- 外框 `rounded-act-md border border-line bg-surface`，上下两段：
  - 头部（`bg-surface-subtle`，高 32px）：20px 头像、发送方标题（`title`，即子智能体 `description`）、蓝色「来信」（`text-act-xs text-info`）、状态（同派发卡片的 `AgentStatus`）。整条头部是按钮（悬停 `bg-surface`），点开右侧「子 Agent」并选中发送方。
  - 正文（上边一条 `border-line` 分隔）：信的内容（去掉 `<agent_message>` 外壳），按聊天 Markdown 渲染，`text-act-md`，左边与头部的标题对齐。超过 6 行折叠，底部「展开」。
- 位置：唤醒空闲主会话的来信是那一轮的开头（没有用户提问时代替提问卡片的位置）；主会话运行中读到的来信留在它被读到的位置。来信卡片不收进「Worked for」：这一轮结束后，它显示在过程组外面、最终回复前面（运行中读到的那张按原位置排在过程组后）。
- 出现时轻轻上浮淡入（`rise-in`），减少动态效果时直接出现。
- 状态：发送方运行中显示转圈「运行中」，跑完一起变为已完成等。发送方查不到时（老数据、改造前派出的旧外部子智能体）不显示状态。

后台 Bash 和 PowerShell 通知仍是 `BackgroundNoticeRow` 分隔行；用户停止的任务，通知行状态写「已停止」。

### 2.2 右侧列表里的实时动态与来信

- 运行中的子智能体，列表第二行显示它此刻在做什么（`SubagentListItem.activity`），随列表刷新，远端还受缓存影响。文案来自子智能体的实时事件（`SubagentActivity`：正在思考、正在读取 · 文件名、正在搜索 · 模式、正在分析、正在整理回复等），不显示模型输出的正文。
- 数据源提供最近来信时（`SubagentListItem.lastMessage`，`at` 在最近 6 秒内），这一行先显示「来信：」（`text-info`）加信的第一行，同时最右那一格的转圈换成 7px 蓝点（`bg-info`）；6 秒后恢复显示动态和转圈。这条展示可用 mock 覆盖，不能据此推定真实 Host 已提供来信摘要。可操作的本地行悬停时换成停止按钮。
- 运行动态来自 Host 内存里的子会话活动，服务重启后要等新事件。通用 / 探索 / Fork 没有动态时写「正在思考」；Codex / Claude Code 有子会话时同样读动态，没有动态时不写这一行。
- Web 端没有右侧面板，不显示动态；来信同样是卡片（没有头像，头部是名字、「来信」、状态文字）。

## 3. 子 Agent 详情

### 3.1 顶部栏

一行，高 44px，从左到右：

1. 返回按钮：只有 `‹` 图标（`IconButton`，可读名称「返回子 Agent 列表」，Tooltip「返回」），不写面包屑。
2. 18px 头像 + 标题（`h2`，单行截断）。悬停标题给完整标题、类型和「后台」。
3. 模型名（`agentModelLabel`，`text-text-muted`，最宽约 96px，超出截断，悬停看原始模型 id）。没有模型时连同分隔点一起不显示。
4. 「状态文字 · 耗时」：与列表行右下同一个 `SubagentStatus`。
5. 最右：对话 / 轨迹切换（`SessionViewToggle`）。本机含 Codex / Claude Code。远端没有切换控件。

### 3.2 正文

- **本地 / Fork / Codex / Claude Code**：默认看对话，和主会话走同一套轮次渲染（`groupMessagesIntoTurns` + `TurnView`）：委派的任务是提问卡片，运行中过程平铺，结束后收进「Worked for」，最终回复留在折叠外；回复操作里不提供「分叉会话」。切到轨迹时复用 `TrajectoryView`（`variant="panel"`），它自己订阅子会话的 cell（不靠投影 context，那只跟父会话换新），子会话没到之前显示「正在加载轨迹…」。
  - Fork 在顶部栏下面多一行「从主会话 #N 分出」，Fork 的对话和轨迹都不含从主会话复制来的前缀。
  - 运行时每次读取结束后隔 750ms 再读。结束后读到非空记录就停止，记录为空或读取失败时，非外部类型最多再试 20 次，Codex / Claude Code 直接回退。无记录时显示最近结论（Markdown），没有结论写「没有执行记录。」。状态从运行中变为结束时保留已有内容。
  - 记录暂时读不到时一行「执行记录暂不可用，正在重试。」；组件卸载、切子 Agent 或切会话时取消后续刷新，迟到响应不更新新视图。
- **Codex / Claude Code 的记录文件入口**：它们和本地子 Agent 走同一条读取链路（引擎驱动一步一步写进子会话），所以有对话、有轨迹，顶栏下面多一行入口：「<类型> 记录文件」、路径（等宽，从尾部截断）、复制路径、在系统文件管理器中显示；找不到文件时入口下写「找不到这个记录文件，可能已被 <类型> 清理或移动。」。新旧外部子智能体结束后读不到记录时（报错或为空）都不重试，直接显示最终回复（Markdown）加这一行入口，不显示「执行记录暂不可用，正在重试。」。
- 运行中在底栏放「停止」危险按钮，旁边显示停止失败的文字。Windows 把按钮放左侧，避开右下角输入法浮条，其他平台仍放右侧。

### 3.3 数据与格式

- `sessions.getSubagents` 在面板挂载后立即读取列表。每次请求完成后再定时刷新，有运行中的子 Agent 时隔 1 秒，空闲时隔 5 秒。列表项 `SubagentListItem` 内容不变时复用引用，只在运行中推进耗时。
- 状态文字：`SubagentStatus` 只写文字（运行中、已中断、失败、已结束），不叠图标，不写「第 N 轮」；运行中整段绿色（`text-operational`），失败 `text-on-danger`。耗时用 `tabular-nums`，宽度不跳。
- 耗时按最近一次激活算：运行中是「现在 − `activeSince`」，结束后是「`endedAt` − `activeSince`」。格式：不到一分钟 `38s`，一分钟以上 `1m 12s`，一小时以上 `1h 05m`（`formatAgentDuration`）。
- token：`SubagentListItem.totalTokens`，取子会话快照的 `usage.totalTokens`（input + output + cache read + cache write 累加，与输入框用量胶囊同一口径），通用 / 探索 / Fork / Codex / Claude Code 的子会话都有；格式 `formatTokenCount`（`999` / `18.4K` / `1.2M`）后接「tokens」。读子会话失败时不填。列表在数值缺失或为 0 时均隐藏。
- 子 Agent 模型优先取运行中动态，再取激活记录、最近请求头和子会话模型选择。不能从用途猜测模型。

## 4. 后台任务

只列后台 Bash 和 PowerShell 命令。后台子 Agent 在「子 Agent」面板显示。列表跟随运行任务的服务进程，重启该服务后不再显示上一进程的任务。

### 4.1 列表

- 面板每秒轮询 `tasksApi.listBackground`；按「运行中 · N」「已结束 · N」分组，空组不显示。
- 每行是一个整行按钮：左 `SquareTerminal` 图标；中间上行是 `description`（单行截断）加环境图标（沙盒 / 真实环境，`EnvironmentIcon`），下行是命令原文（等宽、单行截断，悬停给全文）；右侧状态。
- 状态：运行中是转圈加已运行时间（`accent`）；已完成且退出码为 0 是勾加「退出 0」（`success`）；非零退出是叉加「退出 N」（`on-danger`）；已停止、已中断是灰色文字。没有退出码时写「已完成」「失败」。
- 时间格式：`25s`、`3:27`、`1:02:03`；运行中算到现在，结束后算到结束时间。
- 空态「这次对话还没有在后台跑的命令。」；没有会话时「选择会话查看后台任务。」；读取失败「无法加载后台任务：…」。

### 4.2 详情

- 顶栏：返回（`IconButton`「返回后台任务列表」）、标题（`description`，单行截断）、状态。
- 信息四行（`dl`）：命令（等宽，可换行）、目录、环境（沙盒 / 真实环境，带图标）、时间（运行中「已运行 X」，结束后「运行了 X」）。
- 本机输出卡的标题是「输出 · N 行」。结尾的 CRLF 或 LF 结束最后一行，保留正文中的空行。标题右侧有「跟随最新」复选框（默认开）和复制按钮。复制失败显示重试提示。正文是等宽预格式化文本，长行折行。运行中每秒拉取输出，结束后再取一次。没有输出写「还没有输出。」（运行中）或「没有输出。」，读取失败写「无法读取输出：…」，此时不可复制上次的内容。
- 远端详情只显示命令、目录、环境、时间和任务状态，不提供本机的输出卡和停止操作。对话中「后台」按钮在两端都提示查看详情。
- 本机底栏运行中显示「停止后会告诉模型是你停的」和「停止」危险按钮，失败时提示「停止失败：…」。Windows 的停止按钮靠左，其他平台靠右。结束后写「命令已结束。」。

## 5. 侧边对话

右侧面板 Tab 类型 `sideChat`：`{ id: "side-chat:<sessionId>", title, sessionId, parentSessionId, inheritedTurnCount?, runningTurnExcluded? }`。视图 `SideChatView` 外包 `SessionProjectionScope`：通过 `bridge.watch` 给非选中会话一份投影，复用外层 store 与 bridge，不改变当前选中会话。

### 5.1 入口

- 对象启动页入口「侧边对话」，说明「另起一条线问，带上目前为止的上下文」；「+」菜单里「侧边对话」排第一。启动页另有分组「本会话的侧边对话 · 已收起」，列出本主会话下当前没有打开 Tab 的侧边对话（`sessions.listSideChats`），每项带「N 分钟前更新」等相对时间；点击重新打开为 Tab，不新建会话。
- 只有本机运行目标显示；远端目标隐藏入口。
- 打开失败时错误显示在主 Composer 的 notice：「主会话还没有完成的一轮，暂时不能开侧边对话。」「侧边对话里不能再开侧边对话。」「主会话暂时不能分出侧边对话，请稍后再试。」「侧边对话没有打开，请重试。」

### 5.2 Tab 规则

- Tab 栏只显示 `parentSessionId` 等于当前主会话的侧边对话；切换主会话后它们隐藏，若激活的是侧边对话则回到启动页。
- 图标：空闲为 GitFork，其他状态显示会话状态点（running / approval / unread / failed，复用 `SESSION_STATUS_META`）。
- 标题：侧边对话自己的会话标题（非空且与父标题不同时，保留手动命名的 `New chat` 或「新会话」）；否则首个用户问题（最多 40 字）；再否则「侧边对话 N」。首次提问时视图会把会话重命名为该问题（`runtime.rename`，每条只写一次），让已收起列表能认出它。
- 关闭按钮的动词是「收起」：只收起 Tab，侧边对话仍保存。

### 5.3 面板内容

- 消息流顶部是居中的小分隔线（两侧细线，随内容滚走，不做框和按钮）：「继承主会话 N 轮」；打开时主会话正在运行则为「继承主会话 N 轮，不含进行中的第 N+1 轮」；重新打开的 Tab 从窗口计数（无后缀），数不出时为「继承主会话的上下文」。
- 继承的消息不显示：隐藏 `sourceSeq ≤ lineage.parentBoundarySeq` 的 block 及这些 run 的合成 block。「加载更早的消息」只针对分叉后的历史。
- 空状态「在这里另起一条线问，不打断主会话」；Plan 模式下附一行「默认 Plan 模式，只用只读工具；需要改文件时在输入框里退出 Plan。」，否则「这里的对话不会回到主会话。」。 这里引述当前界面文案。实际工具范围见[侧边对话设计](../collaboration/side-chat-design.md)，Plan 仍可能包含 `todo_write` 等有状态操作。
- 读取失败「侧边对话读取失败：… 重试」；加载中「正在加载侧边对话…」。
- Composer：surface 为 `followup`，分叉后有工作区且处于非 Chat 模式才切到 Plan，其他情况沿用分叉状态；模型初始为主会话模型，可按侧边对话单独切换（存 `SessionLocalStore.selectedModelId`）；有权限模式控件；没有消息队列（运行中输入锁定，按钮变停止）；没有轮次导航、轨迹和批注。
- 面板里看得到就算读过：跑完一轮不留未读点。

## 6. 验收

- 浏览器 mock 的子 Agent 与后台任务场景见[前端验证清单](../../FRONTEND_VERIFICATION.md)；真实的子 Agent 停止、后台命令输出刷新、侧边对话打开 / 收起只能在 Electron 下验。
- 浅色、深色与 360px 宽都要看：列表行右侧两行不挤压标题，详情顶栏在窄宽下只让模型名和标题截断，不换行。
