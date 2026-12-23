# 聊天输入框规范

管 Composer（`components/Composer.tsx`、`components/composer/**`）：形态、`+` 面板、模型菜单、Slash 菜单、运行模式、附件、Skills、发送队列和状态行。Runtime 模式契约见 [Agent 形态与三种工作模式](../agent-runtime/agent-forms-and-modes.md)；运行目标（工作区 / 分支 / 运行位置）见 [front-workspace-git-worktree-context.md](front-workspace-git-worktree-context.md)；`@` 引用与回复批注见 [front-composer-file-mentions-and-response-annotations.md](front-composer-file-mentions-and-response-annotations.md)。

## 定位

Composer 是整页的操作中心，一套可复用的输入系统，有两种 surface：

- `followup`：已有会话底部的贴底输入面板，默认低高度，服务「继续追问」。
- `initial`：新会话时居中的输入面板，发送首条消息后切换为 `followup`。

两种 surface 是同一个 Composer：ConversationView 只挂载一次，切换时只换外层布局 class，焦点、输入法状态和草稿都保留。

| surface | 结构（从上到下） |
| --- | --- |
| `followup` | Review strip → 发送队列托盘 → panel → 只读状态行 |
| `initial` | 运行目标行 → 发送队列托盘 → panel（多行） |

原则：像桌面应用里的 follow-up command bar，不是网页表单或大白卡片；复杂能力收进左侧 `+` 面板，默认态不铺开入口；不显示语音按钮；菜单一律用弹出下拉，不用静态选择框。

## 外观与控件

- 外框：`bg-surface`、1px `border-composer`（聚焦 `border-composer-focus`）、`shadow-act-composer`（聚焦 `shadow-act-composer-focus`）。这是阴影规则的例外，因为输入框需要轻微浮起；不用蓝色描边或光晕。色彩与 token 规则见 [front-视觉token规范.md](front-视觉token规范.md)。
- 单行 / 多行（同一个 grid 容器切换 `grid-template-areas`，不允许 remount textarea，打字时切换不丢焦点和光标）：

| | 单行（inline） | 多行（stacked） |
| --- | --- | --- |
| 外框 | 胶囊（`rounded-act-pill`） | `rounded-act-xl`（18px） |
| grid | `plus mode input model send`（Agent 无 mode） | `input` 全宽 / `plus mode model . send` |
| 模型按钮 | 输入区右侧、发送按钮左边 | 底部工具行 `+` / 模式之后 |
| 输入区 | 单行 | 最高 200px 后内部滚动；新建页最少 2 行 |

- 进入多行：按单行宽度测量会折行、文本含换行、有附件 / Skill / 回复引用、新建页、窗口不超过 600px。回到单行只在输入框完全清空且没有附件、Skill、引用时；进入多行后删到一行仍保持多行（`stuckStacked`），避免外框来回跳。测量用单行宽度下的渲染高度。
- 控件：

| 控件 | 规格 |
| --- | --- |
| `+` | 28px 圆形 ghost IconButton，hover 和面板打开时出底色，`aria-expanded` |
| 模式 chip | Agent 不显示。Plan / Chat 为 `[图标 名称 ×]`，高 24px、13px、胶囊；Plan `bg-warning-soft text-on-warning`，Chat `bg-operational-soft text-operational`。`×` 是独立 IconButton（`退出 Plan 模式` / `退出 Chat 模式`），焦点在 chip 内按 Backspace 同效；运行中禁用；退出后焦点回输入框。当前实现渲染图标 + 名称（`ComposerToolbar.tsx`），模式靠名称文字区分，颜色只是辅助，不是唯一区分依据；状态表达的全局规则见 [front-文案与状态表达规范.md](front-文案与状态表达规范.md) |
| 模型按钮 | 无边框文字按钮，`text-text-muted`，最大宽 220px 截断 |
| 发送 / 停止 | 28px 圆形 IconButton + 上箭头，按模式着色：Agent `accent`、Plan `warning`、Chat `operational`；停止按钮保持 primary，不跟模式变色。运行中能入队时显示发送，其他情况显示停止。不能发送时 tooltip 与 aria-label 写原因 |

- operational green 只表示运行、连接、确认（及 Chat 模式），不用于模型选择、附件、普通 `+` 或菜单选中；菜单行 hover / selected 用中性底色和勾选，不整行涂模式色。
- Context usage 只在 follow-up 底部状态行右侧显示和打开，默认中性，接近阈值（75% 黄、90% 红）才变色。
- `+` 面板、操控电脑授权框、模型菜单、速度菜单、Context 用量、状态行两个统计胶囊面板和新建页三个运行目标菜单由同一个 `ComposerOverlay` 管理。同一时间只开一个，被顶掉的浮层不抢回焦点。斜杠菜单随输入内容出现，与其他浮层互相收起。
- 占位文案：

| 情况 | placeholder |
| --- | --- |
| Agent 新建页 | `描述你要做的事，/ 调用命令`（@ 引用文件上线后再加「@ 引用文件」） |
| Agent 对话中 | `继续追问…` |
| Plan | `描述要规划的改动…` |
| Chat | `问点什么…` |
| 运行中（队列） | `继续追问，运行中发送会进入队列…` |

- 输入框关掉浏览器的拼写检查（`spellCheck={false}`）。提示词里多是路径、命令、标识符和中英混排，拼写检查只会给它们画红线。

## Initial 与 Follow-up 结构

只读的历史会话显示禁用的输入框和原因，保留运行位置、用量及上下文查看。收起添加、附件、模式、模型、权限、队列和发送操作。工程师运行记录也不显示工作区环境与 Review，详见[打开轨迹](../自进化的方案设计/V2-03-Harness自进化页与接口.md#42-打开轨迹)。

- Initial：运行目标行（工作区 ⌄ / 分支 ⌄ / 运行位置 ⌄，无边框文字按钮，可换行；远端无分支按钮，Chat 只在远端显示运行位置）+ 多行 panel（输入在上、底部 `+` / 模式 chip / 模型 / 发送）。`Shift+Tab` 切 Plan（Chat 无效）；不显示 Review strip 与底部状态行，也没有权限控件：新会话的权限取「设置 → 通用 → 新会话 → 默认权限」。
- Follow-up：
  1. Review strip：Git workspace 有未提交改动时显示真实 `Review +N -M`；非 Git 目录显示无计数的 `Review`（进右侧 Review Tab 的初始化空态）；无改动不显示；远端会话和子 Agent 面板打开期间不显示。点击 Review 打开右侧审查面板。没有额外操作时不显示省略号按钮。提交和推送入口位于顶栏的工作区环境。
  2. 发送队列托盘（有排队或已引导消息时）。
  3. panel。
  4. 状态行左侧是只读的运行位置（`⑂ 分支 · 💻 本机` / `⑂ 分支 · ⑂ 工作树` / `🖥 Host · 📁 工作区`）和权限控件，右侧是两个统计胶囊和 context 用量。对话中不能切机器，Chat 左侧为空。普通会话和 Space 成员页只改当前会话的权限，[Space 协调页](../多智能体协作/front-space-成员权限与审批托盘.md)统一改整个 Space 的权限。这些操作都不改新会话默认权限。

## `+` 面板

点 `+` 打开与输入框同宽的面板（`ui/Popover` 锚在整个 panel、`side="top"`、间距 8px，放不下时翻到下方）。`rounded-act-lg`、`bg-surface-raised`、`shadow-act-popover`，行高 28px，高亮行 `bg-hover-overlay`，列表最高 280px；上下都放不下时整张面板遵守 Radix 可用高度，搜索 / 返回行不收缩、列表内滚动。

```text
🔍 搜索 Skills、文件…
📋 Plan   先出计划，确认后再执行      ← 空会话的 Agent 模式示意
💬 Chat   纯对话，不使用工具          ← 当前界面文案，工具边界见下文
─────────────
📎 图片与文件 / 图片                 ← 见「附件」
🖥 操控电脑   手动选择窗口            ← 仅已启用的本机主 Agent 会话
📖 Skills                        ›   ← Chat 不显示
```

- 模式组：空会话列 Plan / Chat 中不是当前模式的；已开始的 Agent 会话只列 Plan；已开始的 Plan / Chat 不列；运行中模式行禁用。 外部引擎不列模式。Chat 的界面说明遗漏了联网、图片生成和可选深搜，见[待处理项](../../exec-plans/tech-debt-tracker.md)。
- 搜索框打开即聚焦，在模式、附件、操控电脑、Skills 中本地过滤，按「模式 / 添加 / Skills」分组。无结果时显示「没有匹配的结果。」打开时就加载 Skills。
- 下钻：Skills › 在同一张卡片内换页，搜索框左侧变 `‹`。模型和 Thinking / 推理强度只在模型菜单里选。
- 键盘：焦点始终在搜索框（combobox + `aria-activedescendant`）；↑↓ 循环并跳过禁用行；Enter / Tab 选中；光标在末尾按 → 下钻；搜索框为空时 ← / Backspace 返回；Esc 子页返回一级、主页关闭；IME 组字时不处理。键盘关闭回输入框；点外面或被顶掉不抢焦点。
- 不展示 Debug / Multitask / Ask 模式和 MCP 入口。

### 操控电脑

默认直接告诉 Agent 要操作哪个应用，无需先选窗。系统权限齐全时，首次操控某个应用通常在[消息区审批](front-中间消息区规范.md#工具审批)，有多个候选窗口时由用户指定一个。完全权限的确认框须说明启用「操控电脑」后会跳过应用审批。只有用户点「始终允许」才会记住应用。

本机新建页和已有主会话共用 `+ › 操控电脑` 手动选窗入口。仅在[插件](front-工作台布局与面板交互规范.md#扩展页)已启用且已加载、Agent 模式、可写且空闲时提供选窗。需先选定工作区和支持图片与工具的模型。远端、侧边对话、子 Agent、工程师、外部引擎、Chat 和 Plan 隐藏入口。

- 先用 `ConfirmDialog` 说明授权限定本会话与所选窗口，允许截图及鼠标、键盘操作。截图保存在本机会话，可回看，参与推理的图片会发给当前模型服务。告知停止位置与急停键。默认聚焦「取消」，Esc 关闭并回到消息框。
- 弹框内「操控方式」每次默认选「后台操控」。提示让所选应用留在后台，可以继续使用其他应用。部分应用会忽略后台输入，无法单独操作所选窗口时暂停。明确选择「前台操控」后，提示窗口须保持在最前，操作会占用鼠标和键盘。取消、停止后不记住这次选择。
- 选「选择并授权」后，新建页先建正式会话并在激活前转移正文、附件和技能。确认会话模型后调用系统选窗。取消选窗不授权，不自动发送。拒绝截图或输入时分别指引检查「屏幕与系统音频录制」或「辅助功能」，再重新选择。
- 输入框上方同时显示模式、状态和目标。自动绑定时显示应用名，手动选择时显示窗口标题。进入会话时按 Host 返回值恢复显示。插件已启用并加载且本机 Agent 正在运行时，即使没有手动选窗也每秒检查一次当前会话的操控状态。任务结束且没有实时操控时停止轮询。
- 手动选择后台时显示「等待观察」，发送消息后直接观察，无需切回。前台显示「等待切回」，发送或恢复后提示 15 秒内切到目标窗口。不能把未确认的模式当成已授权。
- 后台暂停时按原因提示切换到其他应用或检查弹窗和其他窗口。保留停止入口，恢复沿用原模式并重新观察。停止只结束实时操控，已记住的应用仍可复用，[历史截图](front-中间消息区规范.md#操控电脑工具行)仍可查看。无法确认状态时保留停止和急停提示。

**设计参考与取舍**

- [Zoom 屏幕共享工具栏截图，第 4 页](https://mycts.ctschicago.edu/wp-content/uploads/2022/09/cts_zoom_screensharing.pdf#page=4)中，工具栏收起后仍保留共享状态和停止按钮，展开可暂停。
- ActSpace 把目标、状态、暂停或恢复、停止放在同一行，紧邻输入框。480px 下只截断标题，停止与 `⌃⌥Esc` 始终可见。
- 采用会话内固定位置，避免浮动工具栏遮住被控窗口。用户在其他应用中也可用全局急停键。更换目标或模式须先停止，再次选窗授权。

## 模型菜单

- 本机模型支持 Fast 时，在模型按钮旁显示闪电和当前推理速度。菜单提供「跟随模型（当前默认值）」「默认」「Fast」并提示可能额外收费。跟随会清除会话的速度选择，「默认」在模型已选择 Fast 时也可单独关闭加速请求。菜单关闭后焦点回到速度按钮。
- 速度与 Thinking 和推理强度分别保存。每个模型单独选择，重开会话时恢复当前模型的选择。未支持 Fast 的模型、远端会话和外部引擎隐藏速度菜单。

- 本机普通会话在新建时读取「设置 › 模型 › 用途 › 会话默认」。从 `settings.getV4` 取 `models.taskBindings.defaultChat` 和 `thinking.chat`，按完整模型编号匹配可用目录，精确匹配优先于旧别名。用途没有指定思考档位时使用模型本身的默认值。
- 当前草稿的手选优先于用途默认值，切到设置再返回时保留。未手选时跟随设置变更。首发配置与输入框选择一致，创建出的会话沿用本次选择。再次点击「新建会话」重置手选，即使当前仍在草稿页。打开已有会话时优先读取该会话保存的模型和思考档位。
- 模型按钮打开 `ui/Popover`（上方、左对齐、间距 8px），宽约 244px，行高约 34px；选中项只用轻量中性底色 + 勾选。本机和远端是同一个菜单：本机没有可用模型时引导去「设置 › 模型」添加连接，有模型但搜索未命中才提示没有匹配。远端只列 Host 回报的模型、没有 Options，未回报时写「等待 Host 模型」。
- 顶部固定搜索框，打开即聚焦，只在可用模型中按名称、供应商、API model ID、内部 ID 本地过滤；结果按供应商分组（用户可读名称），无匹配的分组不显示。
- 折叠态通常只显示模型名。同名时追加菜单里的连接名，同一连接内仍重名再追加 API model ID。无连接名的旧模型使用供应商名。连接名也相同时按连接编号排序加序号，保留独立分组。悬停提示显示同一个连接名和模型信息。
- `编辑` 只在行 hover / 键盘聚焦或 Options 已打开时出现。Options 由模型能力驱动：支持开关时显示 Thinking（`Switch`，点这一行的文字也切换）；推理强度只列该模型真实支持的 `Auto / Minimal / Low / Medium / High / Extra High / Max`（`Auto` 不覆盖供应商默认）；强制推理模型不能被关闭。
- Options 约 210px，贴在菜单的一侧、和菜单顶边对齐，四边都留在窗口里（`composer/model-options-placement.ts`）。左右：右边放得下（面板加两边各 8px）就放右边，否则放左边；两边都放不下时选空得多的一边，往菜单上叠，叠到面板离窗口边缘 8px。480px 的最小窗口宽度下一定是叠着的，这时别的行的 `编辑` 被盖住，要换一个模型编辑得先收起 Options。上下：Options 比菜单高、底边会伸出窗口时（模型少、推理档位多）往上挪，挪到底边离窗口底 8px。位置在点 `编辑` 时算；列表滚动、改搜索词、窗口大小变化都会收起 Options。设置页「用途」的模型下拉是同一个菜单，规则相同。真实浏览器里的回归：`pnpm --filter @actspace/desktop test:control-bounds`。
- 不提供上下文长度选择器，模型用注册表声明的最大上下文。`--motion-fast`（120ms） opacity + transform 过渡，reduced motion 取消；Esc 关闭后焦点回模型按钮。

## `/` Slash 菜单

`+` 偏鼠标、附件和多选，`/` 偏键盘搜索与快速调用，二者共享行为和 Skill registry，不要求内容一致。菜单只有 `Functions` 与 `Skills` 两组，不增加 Commands / Modes / Tools 等分类；Function 必须对应真实行为，不放占位。实现：`composer-slash-commands.ts`、`composer/SlashMenu.tsx`。

### Functions（固定顺序，不按字母排）

| 命令 | 行为 | 选择后 |
| --- | --- | --- |
| `/plan` | `onModeChange("plan")` | 清除查询并恢复焦点；当前模式项显示勾选（中性底色） |
| `/agent` | `onModeChange("agent")` | 同上 |
| `/compact` | 经统一 `submitTask` 提交压缩，空闲执行、繁忙排队 | 清除查询，提交命令和运行选项，不附带附件或批注。配置仍传已选 Skill |
| `/status` | `onExpandContext`，打开 Context 视图 | 清除查询并恢复焦点 |
| `/review` | `onOpenReview` | 同上 |
| `/side` | 把输入替换为 `/side `，不执行 | 发送 `/side 问题` 在右侧新开侧边对话并把问题发到那里（只发 `/side` 则只打开）；失败恢复草稿并报错 |

- 运行中移除 `/plan`、`/agent`，`/compact` 可排队。Chat 只列 `/compact`、`/status`，不列 Skills。外部引擎只保留 `/review` 和 Skills。普通主对话有 `onOpenSideChat`、本地目标且非 Chat 时可用 `/side`，侧边对话自身不提供。菜单 DOM ID 按实例生成。
- 菜单层不直接访问文件系统、Skill 文件或 Runtime；`/compact` 的执行经 App / IPC 的 `submitTask`，由 Host Task 服务负责（见 [Task/Run 契约](../agent-plugin-runtime/agent-task-run-lifecycle.md)）。

### Skills

- 数据来自 `skillsApi.list({ workspaceRoot })`，只展示 `enabledForAgent=true`、`shadowed=false`、`status=available`；项目级在用户级之前，同级按 name 升序；搜索匹配 name 与 description（不区分大小写）。
- 点击或 Enter 切换绑定、清除查询、关闭菜单并恢复焦点；绑定语义与 `+ > Skills` 完全一致，菜单不负责安装、卸载、启停。
- 首次打开按 workspace 懒加载并复用缓存，workspace 变化后失效重载。加载中只在 Skills 分组显示 loading，Functions 仍可用；空列表「暂无已启用的 Skills」；失败「Skills 暂不可用。」+ 重试，不关菜单。

### 触发、搜索与键盘

- 仅当 Composer 可编辑（流式时需支持消息队列），且完整草稿匹配 `^/[^/\s]*$` 时打开：`/` 必须是第一个字符；普通句子、URL、含后续 `/` 的路径、代码里的 `/` 不触发；输入空格或换行后关闭；粘贴完整命令也打开并定位精确匹配。
- 空查询显示完整 Functions + Skills；有查询时同时过滤两组，无结果的组不显示标题；Function 匹配 command、label、description 与英文检索别名，精确 command 前缀优先，其余保持固定顺序。无任何匹配显示「没有匹配的功能或 Skills」。
- 输入框始终保留真实焦点。↑↓ 在可见结果中循环；有活动项时 Enter 选择，没有时回到普通发送逻辑；Shift+Enter 换行并关闭菜单；Tab 不被劫持，非 Chat 可用 `Shift+Tab` 切换 Plan，忙碌时仍受模式切换限制；Esc 关闭但保留草稿；点外部关闭，查询再变化允许重开；IME 组合期间 Enter 不选择也不发送（`isComposing` / `keyCode === 229`）；hover 只改 active，单击才执行。
- 无障碍：编辑器暴露 `aria-expanded` / `aria-controls` / `aria-activedescendant`；结果 `role="listbox"`，行 `role="option"`；分组标题不进键盘序列；Function 可访问名称含不带 `/` 的命令名和作用，Skill 含 name、description 与是否已绑定；selected / active / disabled 不只靠颜色。

### 布局

- 宽窗口：锚定输入区左侧，宽约 520px，不超过 Composer 可用宽度；窄窗（≤ 600px）左右贴 Composer 内边界。`initial` 向下展开，可见高度限制约半个视口；`followup` 向上展开，最高 420px；内部滚动，不推动消息流。
- Function 与 Skill 都是紧凑单行：小图标 + 名称（Function 不带 `/` 前缀）+ 可选勾，description 右对齐、一行，空间不足先截断 description，command 必须完整可见（`compact` 用 `Asterisk`，`status` 用 `ChartPie`，`side` 用 GitFork）。active / hover / selected 用中性底色，模式语义色只出现在小图标或 mode chip。`--motion-fast`（120ms） 过渡，reduced motion 取消。

## 运行模式

- 普通主会话使用 `actspace.main`，新会话默认 Agent，另有 Plan 和 Chat。`+` 菜单按上文「模式组」条件显示。已经有消息的 Agent 会话只提供切到 Plan 的入口。
- 切换在服务确认后影响后续发送，不改变运行中的轮次。流式期间禁用模式切换，启用队列时仍可编辑下一条消息。模式按会话保存，切换时校验 revision 并写入 `agent/mode-set`，切会话或重启后从投影恢复。
- Chat 切到 Plan / Agent 必须有工作区；缺失时先选工作区再写入模式。
- 工具按声明、装配状态和会话条件筛选，模式切换不会绕过运行时门禁。提示词负责行为指导。详见[形态与模式](../agent-runtime/agent-forms-and-modes.md)第 5 节。

| 模式 | 用户意图 | 工具范围 | 运行时硬边界 |
| --- | --- | --- | --- |
| `Chat` | 对话、联网、图片生成 | `web`、`generate_image`，可选 `deep_search` | 不暴露工作区文件、Bash、Browser 或子智能体。隐藏工作区、Skills 和权限入口 |
| `Plan` | 调查、分析、出计划 | 声明支持 `plan` 的工具 | 可探索文件、联网、分析图片、更新 Todo、管理任务和受限委派。深度搜索与文档解析取决于开关 |
| `Agent` | 规划并执行 | 声明支持 `agent` 的工具 | 包括符合条件的自写工具，不含 Chat 专用的 `web`。Space 工具还看会话归属，实际执行受工作区边界和审批约束 |

- 新工具必须明确声明可用模式。自写工具只在 Agent 模式可见。Plan 的行为指导以独立 system prompt segment 注入，先理解目标与实现，有关键未知先提问，计划列明目标、边界、关键决策、顺序、验证和风险，不得声称已编辑或已测试。
- Skill 是上下文指导不是权限包，不得绕过当前模式的工具 profile。

## 附件

入口按能力决定，`components/composer/attachment-entry.ts` 的 `attachmentEntry` 从上往下取第一条：

1. Chat：「图片与文件」，说明「PNG、JPEG、WEBP、GIF、TXT、Markdown、JSON、CSV」。
2. 能接受文件的目标（远端，`capabilities.attachments.files`）：「图片与文件」，没有说明。
3. 本机 Agent / Plan，「文档解析」打开且已连接 DeepSeek（`useDocumentParsingAvailable`，跟着 `settingsChanged` 刷新，不用重启）：「图片与文件」，说明「PNG、JPEG、WEBP、GIF、PDF、Word、PPT」。
4. 其余：「图片」。

消息流里编辑提问时的 `+` 按钮跟着同一条规则：第 4 种是「添加图片」，其余是「添加图片或文件」。

| 入口 | 可选类型 |
| --- | --- |
| 「图片」（`dialogs.selectImages`） | png、jpg、jpeg、webp、gif |
| 「图片与文件」本机 Chat（`dialogs.selectFiles`） | png、jpg、jpeg、webp、gif + txt、md、markdown、json、csv；不支持 PDF、DOC、DOCX |
| 「图片与文件」远端 | 可选择普通文件，受上传限额和目标模式约束 |
| 「图片与文件」本机 Agent / Plan，文档解析可用（`dialogs.selectFiles({ documents: true })`） | png、jpg、jpeg、webp、gif + pdf、doc、docx、ppt、pptx；文档由 `read_document` 读取 |
| 剪贴板粘贴 | PNG、JPEG、WebP。主进程校验签名后写入 `<桌面端目录>/artifacts/composer-attachments/`，单张最大 20 MiB |
| 拖放 | 图片按 MIME 与扩展名（含 bmp、svg、heic、heif）判为图片，其余为文件 |

- 点击「图片」立即关闭 `+` 面板再调起系统文件选择器；取消不产生附件、错误或空占位；重复路径去重。
- 草稿预览使用主进程生成的有界 `data:` 缩略图或拖放时的临时 `blob:`。禁止把 `file://` 交给 Renderer，禁止把预览 Base64 写入会话事件。
- 发送时[主进程](../../../apps/desktop/src/main/remote-hosts/session-router.ts)向会话所在 Host 上传字节，每条最多 10 个附件，单件不超过 20 MiB，合计不超过 50 MiB。Host 在接纳任务前将上传绑定到会话和提交，写入制品引用。历史图片按[会话制品](front-右侧面板与文件渲染规范.md)补载预览，无需原文件仍在。读取失败保留元数据。
- 展示：附件位于 panel 内、输入框上方，有附件时进入多行。图片显示 48px 真实缩略图，点击在右侧打开 Image Tab（发送后的用户消息图片同样是可聚焦预览按钮），不新增模态层；文件附件只显示文件名。删除按钮约 18px 点击区、11px X，默认隐藏、hover / 键盘聚焦附件时出现，只移除 Composer 附件，不删原文件；切模式不清空附件。
- 「图片」表示把本地图片作为用户输入附件，不依赖 `generate_image` 设置。Composer 不因主模型是否原生支持图片而禁用发送：原生视觉模型收图片内容，文本模型收附件元数据并在模式与配置允许时调用 `inspect_image`，工具不可用时由模型如实说明，不得伪造视觉结论。
- 系统文件选择、preload IPC、本地预览和多模态请求的验收必须在真实 Electron 完成。

## Skills 页

复用「扩展 › Skills」与主 Agent 的 Skill 目录，不做推荐市场、远程安装或 Composer 内管理；它是 `+` 面板里的一页。

- 列表规则同 Slash 的 Skills；每项显示 name 与 description，不显示绝对路径、来源目录或卸载操作；加载中、空列表、IPC 失败（简短错误 + 重试）、无匹配各有一行说明，不伪造样例。
- 多选：点击或 Enter 切换，面板不关；已选行用中性 selected 底色 + 勾选。已选 Skill 以可移除 pill 显示在输入区上方（与图片附件同层、文字型外观，可换行），删除按钮名为 `移除 {skillName}`。
- Composer 内的多选状态不改变全局启停，切换 initial / follow-up 保留选择，发送后不自动清空。已发消息保留当次选入的内容。
- 提交使用 Skill ID，旧条目没有 ID 时回退到名称。服务按 `selectedSkillIds` 去重并在目录中查找，每项最多保留 65536 个 UTF-16 码元。找不到或读不到时明确失败。所选正文随用户消息进入上下文，目录发现、保存与回放规则见[Skill 加载规范](../tool-system/agent-skill-loading.md)。

## 草稿与历史输入

- 未发送的文字和附件按 `sessionId` 隔离，存在 `SessionLocalStore`（`composerText`、`attachments`），进入设置页、切会话后返回都恢复自己的内容，附件不会带到别的会话。
- 图片预览 blob URL 在附件发送成功、被移除、被恢复草稿替换、所在会话被 evict（归档、删除、移除 Host 或工作区）时释放；离开会话页不释放。
- 草稿只在应用运行期间保留，不写 Journal；发送开始后清空；尚未持久化就发送失败则回填文字和附件，且必须校验原会话 ID，不得跨会话回填。
- 新建页首次发送时，以会话创建成功为界。创建失败时把草稿留在新建页。会话已建好但配置或提交失败时，草稿和提示仅归属该会话，下一次新建会话从空白开始。
- 历史输入来自当前会话已持久化的用户文字，从旧到新；不恢复附件、模型、模式或 Skills。输入框为空时 `ArrowUp` 从最近一条向前浏览，`ArrowDown` 向后，越过最新一条恢复为空；非空文字和多行文字用 textarea 原生方向键；Slash 菜单打开时方向键归菜单；IME 组词期间不触发。

## 发送队列

回合运行中（含上下文压缩中）发送的消息进入输入框上方的托盘，当前运行结束后按顺序自动发出，每条一个新回合、不合并。实现：`composer/MessageQueueTray.tsx`，队列由 Host TaskLedger 按会话持久保存，Renderer 只投影状态。

- 空闲时发送（没有运行中的回合、队列为空且没暂停、没有别的发送在途，且不是 `/compact`）不经过托盘：发送瞬间以乐观 run 在消息流里显示这条用户消息，并为它申请 run id（`agentRunId`），Host 用同一个 id 开始这条任务，消息原地继续。Host 还没开始前它在快照里仍是 pending，托盘投影跳过它；这时点停止就是取消这条任务，乐观消息随之卸下。Web 端同样跳过空闲会话的队首。

- 托盘是 Composer 根节点的子元素（panel 之前、Review strip 之后），不在 panel 里，不随 panel 圆角和单行 / 多行变化；与 panel 同宽、间距 6px，`rounded-act-lg border-composer bg-surface`，无阴影；空队列不渲染。没有标题行，计数与发送时机（`N 条排队，当前运行结束后依次发送` / `即将发送` / `N 条已引导`）在第一行左侧图标的提示里。暂停时列表下多一行 `已暂停` + `继续发送`。最多露出 4 行（每行 36px），再多在托盘内滚动，不推动 panel。
- 排队行：单行摘要，左侧 `ListOrdered` 图标；右侧依次是附件 / 引用数量（`1 个文件 · 2 条引用`，窄窗隐藏）、`↳ 引导`、删除、`···`，三个动作平时 60% 不透明，hover 或键盘进入该行变实。`···` 只有 `编辑`（输入框为空才可用，把这条放回输入框并移出队列）和 `上移`；删除不二次确认。`/compact` 行用等宽字体标 `命令`，没有引导。已引导行排在最上方，行首绿色呼吸圆点，文本 muted，右侧 `下一步读取` + `撤回`。
- 运行中只在启用队列且 `canSend` 为真时显示 ↑ 加入队列。判断包括文字、附件或批注，模型、目标及提交状态也须允许发送。否则显示 ■ 停止。正在停止、没有取消回调或 Host 不可达时禁用。自动压缩沿用当前运行的取消信号，无法取消的独立 `/compact` 才提示「压缩完成后可继续」。
- `↳ 引导` 把该 Task 指定给当前 Run，Host 在下一步边界交付，模型下一步开始时读到（正写最后回复时回合多跑一步）；被领取后以普通用户消息出现在当前回合对应位置，不加标记并从托盘移除。没有运行中回合不显示；压缩中、等待审批显示但禁用并悬停说明。`撤回` 或回合结束时未被读到的引导回到队首；引导被拒（附件 / 引用失效）回到队首并在 Composer 顶部提示原因。
- Host 接纳前明确拒绝的提交恢复草稿，回执未知先核对结果。接纳后执行停止、失败等情形按[任务生命周期](../agent-plugin-runtime/agent-task-run-lifecycle.md)暂停队列，不自动发出，点 `继续发送` 显式恢复。例外：暂停时没有活动运行、维护或已领取任务，队列里也没有遗留消息，则新消息由 Host 接收时同时解除暂停并立即执行（fork 会话首次发送同理）；有遗留消息时新消息排队尾，整条队列保持暂停。客户端刷新不重复提交。Host 重启保留队列的暂停状态。运行中断时先恢复原任务，完成后按顺序处理未暂停的队列。连续 3 次续跑均中断时暂停，等待手动继续。Web 与 Desktop 语义相同，详见[服务重启](../架构优化/服务边界-V1-04-重启.md)。
- 暂停且还有待发消息时，输入内容后按钮为「加入队列」，提示点「继续发送」后依次发送。远端离线或重新连接时，保留队列、顺序和草稿，托盘显示连接状态并禁用队列操作。操作中途断开时提示重试，编辑和撤回不改写本地草稿。
- 一轮步数打满（`turn/end` 的 `reason` 为 `step-limit`）的轮尾提示见 [front-轮尾与导航规范.md](front-轮尾与导航规范.md)；该情况在 Run 层记为 failed，但不再使队列暂停。

## 状态行统计胶囊

实现：`composer/ComposerStatsPills.tsx`、`composer-stats.ts`；模型侧计时在宿主投影 `packages/session/session-projection/src/facts.ts`。follow-up 状态行右侧、context 圆环左边有两个整会话累计的胶囊：

| 胶囊 | 文字 | 不显示 | 只读（span） | 面板 |
| --- | --- | --- | --- | --- |
| 会话统计（`Gauge`） | `N 轮 M 步 · 43 tok/s` | 还没有任何一步 | 模型用时、工具用时、TTFT 步数都为 0 且没有输出速度 | 「会话统计」：模型用时 / 工具调用用时 / 首 token 平均（TTFT）/ 输出速度（TPS），有值才出行 |
| 会话累计消耗（`Database`） | `累计 12.2K tok · 缓存命中 80%` | 计费输入和输出都为 0 | — | 「会话累计消耗」：标题值为精确总量，标题下一行说明口径（每次请求的输入含缓存加输出之和，每步都会重发上下文，所以远大于当前窗口占用）；缓存命中 / 未缓存输入 / 缓存读取 / 缓存写入（非 0 才出行）/ 输出 |

- context 圆环悬停提示「当前上下文窗口占用 ≈32.4K / 1M（估算）」，与「累计」胶囊是两个口径，文案上要能分开。
- 计费输入 = 未缓存输入 + 缓存读 + 缓存写；缓存命中 = 缓存读 ÷（未缓存输入 + 缓存读 + 缓存写），不把「差一点全命中」舍成 100%；输出速度 = 总输出 token ÷ 总解码时长。
- 胶囊是状态行里的纯文字入口（原生 `<button>`，和 context 圆环一致），hover 或展开给 hover 底色；面板是 `ui/Popover`，在胶囊上方右对齐，宽 300–440px。
- 窄窗：状态行始终一行（`flex-nowrap`，右侧不收缩）。状态行是 `@container`，宽度 ≤ 560px 时两个胶囊换成一个合并胶囊（`Gauge`，`M 步 · 1.2M tok`，`data-composer-stat="summary"`），面板「会话统计与累计消耗」上下两段：会话统计（首行「轮次」，再接上表各行）+ 会话累计消耗；合并胶囊总是可点。≤ 360px 合并胶囊只留图标。断点量的是状态行宽度，不是窗口宽度。
- 轮次、步数和 Token 取自全会话的 `activity` 与 `usage`，模型用时、TTFT 和输出速度取 `activity.timing`。首 Token 时间读 `assistant/message.firstTokenAt`，旧会话可从 `assistant/chunk` 补算。模型用时按每次请求从 `request/header` 到 `assistant/message` 或 `llm/retry` 累加，含失败尝试，不含重试等待。
- 工具用时只累加当前会话快照里的工具。快照合并已载入的页面和实时更新。重新打开长会话时，加载更早的记录可能改变工具总用时。

## Context 弹窗

点击状态行右侧 context 用量入口弹出（`components/ContextPopup.tsx`）：总占用与百分比、分段占用条，以及各分段明细 —— 系统提示词、工具、规则、Skills、会话摘要、会话内容（`context-labels.ts`）；「查看完整上下文」进入右侧 Context 面板。已用部分用分段色，未用部分用低对比 `--act-color-meter-track`，不让深灰轨道与数据争夺注意力。偏统计感，不做编辑。

## 不做

- 不做第四种 Debug / Multitask 模式；不做 MCP 发现、配置或占位 UI。
- 不在 Composer 里安装、卸载、启停 Skill（仍属 扩展 › Skills）。
- Plan 不新建独立 Agent loop、可编辑 Plan Document、任务状态机或「批准计划后自动执行」链路，只复用主 loop 并收紧 profile。
- 不在这里新建模型选择器、通用文件管理器或 Skill marketplace。
