# 工作台布局与面板交互规范

管聊天态工作台的分栏、面板宽度、顶部 chrome 让位和折叠恢复。窗口控制按钮与整体视觉见 [front-视觉token规范.md](front-视觉token规范.md)。

## 结构

- 默认首屏两栏：左侧会话栏 + 中间聊天区；右侧对象面板按需打开，打开后三栏。
- 中间聊天区是优先保护的主工作区。左右面板都可拖宽，空间不足时先让位给中间区。
- 左侧会话栏只有 `expanded / hidden` 两态，没有 icon rail。隐藏态不占宽度，由窗口 chrome 左上角按钮重开。
- macOS 隐藏系统标题栏，左栏为系统窗口按钮留出空间。Windows 和 Linux 使用原生标题栏与窗口按钮，默认收起菜单栏。工作台左上操作组从距左边 16px 开始，macOS 保留 86px 避让原生窗口按钮。首窗尺寸与最小尺寸均受主屏可用工作区限制，避免缩放后操作区落到屏幕外。
- SplitView 自研（`components/SplitView.tsx`），工作台面板语义不直接绑定通用 splitter 依赖。底座负责宽度、拖拽、最小宽度、折叠恢复、窗口变化后的校正；工作台层（`WorkbenchLayout.tsx`、`workbench/use-panel-layout.ts`）负责左 expanded/hidden、紧凑覆盖层、右 open/closed 和各区内容。
- Space 标签（见[多智能体协作界面规范](../多智能体协作/front-space-V1-界面规范.md)）用同一套分栏：右栏是 Space 自己的五个固定标签加会话面板，窄窗口沿用下面的 880px 阈值（并排放不下才变覆盖层），没有单独的 1180 / 900 断点；Space 设置页、名册页整页替换中栏，不显示右栏。
- 面板边界只由 SplitView 画一条 1px 中性线，pane 自身不重复加边框；14px 拖拽热区透明，hover / active 只改细线对比度，分隔条要有 hover、active、focus-visible 和 separator 语义。

## 宽度

| 区域 | 默认 | 最小 | 其他边界 |
| --- | --- | --- | --- |
| 左侧展开栏 | 260px | 200px | 最大 360px；拖到约 148px 以下吸附为隐藏 |
| 中间聊天区 | 自适应 | 560px | 空间不足时优先保护 |
| 右侧对象区 | 390px | 320px | 最大 = 工作台宽度 - 当前左栏宽度 - 560px |
| 桌面窗口 | 1440px | 480px | `< 880px` 进入紧凑布局 |

- 「MD 文档」标签有自己的默认右栏宽度 720px（受 `rightMaxWidth` 截断），拖宽只记在文档标签上，不改其他标签宽度。
- 文档标签的「展开面板」通过 `SplitView.rightExpanded` 让右栏撑满主区；主区折成 0 宽但保持挂载，聊天状态与 Composer 草稿不丢，再点一次还原。紧凑布局已是覆盖层，不使用该展开。
- 空间不足时的收敛顺序：先隐藏左侧展开栏保护 560px 主区 → 右栏收敛到 320px，仍不足则关闭 → `< 880px` 进入紧凑布局。
- 阈值 880 = 主区最小 560 + 右栏最小 320，与并排容量同源，不存在两种布局都打不开右栏的宽度。

## 紧凑布局（< 880px）

- 中间区独占窗口，左右面板改为覆盖层，不参与分栏。
- 左覆盖层最大 360px、右侧至少留 48px；右覆盖层最大 640px，480px 窗口下占满主区。
- 覆盖层互斥：打开左侧关闭右侧，反之亦然。遮罩点击、再次点击折叠按钮、`Escape` 都能关闭。
- 紧凑布局不覆盖用户持久化的桌面宽度与 expanded/hidden 偏好，退出后恢复。
- 右侧覆盖面板打开时，中间标题和主区操作退场并关闭中间拖拽命中，让右侧 Tab 可点；左右窗口级入口保持可用。右面板起点随窗口宽度变化，标签组必须避开左侧三个窗口按钮的完整命中区。
- 系统级「快速打开」复用同一个主窗口：宽度收敛到约 640px、在鼠标所在屏幕居中并直接进入紧凑布局，不做第二套迷你页面。它只改原生窗口 bounds，不写 renderer 的 SplitView 偏好；唤起后 renderer 从 Settings 或 Trajectory 返回 Chat、关闭紧凑覆盖层并聚焦 Composer，保留草稿、不自动发送。
- 从宽窗口的设置页唤起时，SplitView 尚未重新测量。按这次唤起的紧凑布局关闭右栏，不等旧宽度更新，保留可重新打开的标签页。

## 折叠与恢复

- 左侧通过显式入口折叠/展开，也可向左拖过吸附阈值收起。按下分隔条后可直接用方向键调宽，Home 保持最窄展开宽度。右侧沿用对象浏览入口开关，不保留右侧 rail。
- 右栏重开时恢复上次有效宽度，窗口已变窄则按当前边界校正；尺寸恢复先取用户上次有效布局，再按当前空间收敛。
- 布局偏好只落 renderer 本地，不走跨进程设置契约。

## 中间主工作区

- 承担消息流、工具流和 Composer；顶部栏单行，不放工作区状态副标题。标题和操作归属真实 pane，不相对整窗居中，也不全部堆到窗口右端。
- 顶部左侧是会话标题；标题前一个 icon-only 按钮在 Chat 与 Trajectory 主视图间切换（只切换当前会话中心内容，不持久化 tab；动态 tooltip / aria label）。右侧是编辑器选择和 Environment（规则见 [front-environment-and-git-actions.md](front-environment-and-git-actions.md)）；对象菜单与右栏开关只属于右栏。左列承载 Sidebar 折叠与会话历史 Back / Forward，顶部不重复渲染 Search。
- Trajectory 是只读派生视图，不是右侧对象 Tab，不出现在 Sidebar 或右侧启动页。切换时保持 `ConversationView` 外壳挂载，Composer、草稿和右栏面板不重置。规则见 [front-轨迹视图规范.md](front-轨迹视图规范.md)。
- 消息流滚动容器占满主区 viewport，滚动条贴主区右边界；阅读宽度由内层容器限制并居中。不要用父级 padding + 负 margin 对冲来摆滚动条。
- 主区当前的页（会话、Space、名册、扩展、Harness 自进化）渲染时抛错，主区显示「这一页出错了」、「重试」和收起的「详情」，Sidebar、顶部栏和右栏照常可用；换页、换会话或 Space、在 Chat 与 Trajectory 之间切换就重新渲染（`workbench/MainBoundary.tsx`，[组件规范](front-组件与交互模式规范.md) §1 的 `ErrorBoundary`）。会话里某一轮出错由消息区自己的那一层接住，到不了这里，见 [front-中间消息区规范.md](front-中间消息区规范.md)「渲染出错」。

### 顶部 chrome bar 让位（强约束）

`WindowChromeBar` 是 `position: fixed; top: 0; height: var(--window-chrome-strip-height)`（44px）的浮层，z-index 在所有内容之上。它用与 `SplitView` 同源的三列 grid：左列宽 = 可见 Sidebar，中列 = 主区，右列 = 已打开的对象面板，宽度由 `WorkbenchLayout` 以 CSS 变量注入；左栏隐藏、右栏关闭或紧凑布局时，对应列退回只容纳窗口控制入口的边缘宽度。

- `window-chrome-bar` 自身 `pointer-events: none`；左列与中间拖拽区按需恢复命中，右列只有操作按钮组恢复命中，避免整块浮层盖住下方 Tab。
- 底部分隔线只画在右侧对象面板列。
- 右栏关闭时，边缘列只保留面板开关的稳定点击区；右栏打开后开关仍归右列，不跨 pane。

chrome bar 既是视觉遮罩也是点击劫持源，所以所有作为 `SplitView.main` 的页面级根容器必须：

- `padding-top: var(--window-chrome-strip-height)`，或内部 grid/flex 第一行给出等高让位区。参考实现：`Sidebar`、`.conversation-shell`、`WorkbenchLayout` 的扩展页容器。
- 不通过改 `WindowChromeBar` 的 `z-index` / `pointer-events` 来避让。

新页面自检：根容器 y=0 一带是否会出现可交互元素？会就必须先让位。

## 右侧对象区

- 承担 Markdown 预览、图片预览、会话级 diff；HTML 和其他文件交给系统默认应用。Tab 与内容渲染见 [front-右侧面板与文件渲染规范.md](front-右侧面板与文件渲染规范.md)。

### 「改动」（Review）

- Composer、Environment 或右侧对象菜单打开 Review 时，以稳定的 workspace Review 对象去重并激活右侧 Tab。它是普通对象 Tab，不替换 `SplitView.main`，不隐藏左栏，不改聊天滚动、Composer 草稿和长期布局偏好。
- 顶部先经过右侧 Tab 行的 chrome 安全高度；内部工具栏是 `no-drag` 点击区。
- Changed files：Review 容器 ≥ 560px 时停靠右侧，更窄时成为独占内容区的文件列表，选中文件后回到 Diff；不用覆盖 Diff 的遮罩。
- 响应式必须测量 Review 容器自身：Files 的 560px 阈值与 split diff 的 640px 阈值不能用窗口宽度代替；窄宽度优先 unified diff。
- 工具栏可横向滚动。Scope、Options、Jump 弹层 portal 到顶层，按触发器定位，避免被 `overflow` 裁切。
- 范围、diff、选项与加载见[Review 变更来源](../core-review-change-sources.md)。切分支、提交和推送见[环境与 Git 操作](front-environment-and-git-actions.md)。

## 扩展页

`extensions` 是独立主区视图，侧栏从上到下依次是「新建会话」「新建 Space」「名册」「扩展」。复用 WindowChromeBar 与 SplitView，主区预留 `--window-chrome-strip-height`，保持会话侧栏可用，隐藏右侧对象区、右栏开关和会话历史前后按钮；返回聊天后恢复已有右栏状态；窄窗选择扩展入口自动关闭侧栏覆盖层。设置页继续整页接管，不塞进三栏。

### 扩展 › 插件页

实现在 `components/extensions/PluginsSection.tsx`（容器和内置插件行）、`PluginBundlesGroup.tsx`（自写插件包）、`RestartAppButton.tsx`；回退提示在 `components/PluginFallbackToast.tsx`。

**结构。** 从上到下三组：「自写插件包」「全局插件」「会话插件」。三组样式一样：标题加计数，下面一个 `rounded-act-lg border border-line bg-surface` 的容器，行之间 `divide-y divide-line`。搜索词同时过滤三组；搜索时自写插件包组只留名字匹配的包，没有匹配且读取没出错就整组不显示，总开关也不显示。

**自写插件包的一行**与内置插件的行同构：

- 左侧：包名（`text-act-sm` 中粗）；下面一排小字，先是包里的插件文件夹（mono），再是它登记的工具（mono 小胶囊），再是"替换内置 X"，再是这个包带来的上下文改动：灰字「改了 N 个文本条目」「带了 M 个 Skill」（数量是 0 或旧 Host 没给时不写）。服务端 `plugin-bundles.ts` 读取 `inspect({ query: "context" })` 后计算数量，按条目的追加 / 覆盖 / 来源包数出，`skills/` 开头的算 Skill；只带上下文文件、没有插件文件夹的包（`plugins` 为空）有计数时也显示成「运行中」，不是「本次未加载」；Host 没在运行时读不到，这两句灰字不显示。加载失败时再下一行写错误的第一行（`text-on-danger`）。
- 右侧依次是：刚做过开关时的生效时机胶囊、状态文字、开关。
- 状态只有四种：运行中（`text-success`）、未启用（`text-text-faint`）、加载失败（`text-on-danger`）、本次未加载（`text-text-faint`）。「本次未加载」表示开关已开、未报加载失败、没有运行中插件，也未命中纯上下文包的运行条件。空包也可能出现这个状态。回退提示条另看启动层级、未解决的修改或失败包的回退记录。总开关刚打开、这次启动还在跑的包，状态写"重启后停用"。
- 开关的结果按生效时机提示：下一步生效、空闲后生效、重启后生效三个胶囊（空闲时当场换好的显示「已生效」），空闲后生效在换上之前和重启后生效一样用 `bg-warning-soft text-on-warning`，其余用 `bg-surface-subtle text-text-muted`。失败时行下用 `role="alert"` 逐条写 Host 返回的原因，有判断的接在括号里；保存本身失败写"保存失败，请重试。开关状态未更改。"。
- 这一组没有新建、编辑、删除插件包的入口：这些都通过对话让 Agent 做。没有包时写"暂无自写插件包"。

**组顶部的提示条**（整行铺满，不用卡片）：

- 等待空闲（warning 底）排在最前，标题是「有 1 项修改在等待空闲」。正文列修改名和等待原因，`harnessUsers` 有值时显示运行中的数量，包括 0。右侧可立即重启。
- 等待重启（warning 底）显示「有 1 项修改在等待重启」和修改名，右侧是「立即重启」。
- 回退（danger 底）：启动回到了更低一级（`last-good`、`builtin`）时出现；回到已批准的版本时，只要引起回退的那条修改还没处理完就一直显示（`fallbackEdit`：状态是 `restart-failed`、main 没有往前走的修改，按出错的插件 id 对应回退记录，没有 id 时取任一条），那条修改被丢弃、改好重新提交或被更新的批准取代后消失；记录指的包这次确实没加载时也出现。不按"是不是这次启动写的记录"判断：失败后退出再打开，原因还在。标题说是插件包、自写插件还是 Host 插件出了问题，副标题有修改名时先写"修改 X 重启后加载失败，"再说回到了哪一级；下面一行写出错的插件和错误第一行；"查看完整错误"展开完整错误和调用栈（`max-h-48` 内滚动，mono）；最后一行"下一步：让 Agent 用 `harness_inspect` 查看并修复"。

**组底部的总开关**「停用全部自写插件」：说明写"打开后只加载内置插件，重启后生效。自写插件包的文件不会被删除。"写 `tools.customPluginsDisabled`。打开后包的行变淡（`opacity-60`）、包的开关不可用。和这次启动时的状态不同时，显示"重启后生效"胶囊和"立即重启"。这个开关不依赖任何插件，插件启动失败时仍可用。

**内置插件的行**被自写插件包替换或停用时，在说明下面加一行淡色小字"已被 X 替换"或"已被 X 停用"。

会话插件「操控电脑」默认关闭，支持 macOS 15.2 及以上。开关显示已保存的 `tools.plugins["computer-use"]`。设置值与本次加载状态不同时，在说明下显示「重启后开启」或「重启后关闭」和「立即重启」。开启并重启后，本机主 Agent 可以申请操控应用，用户也可在[输入框手动选窗](front-聊天输入框规范.md#操控电脑)。关闭时收起新授权入口。重启后不会恢复对窗口的操控，用户选过「始终允许」的应用仍保留授权。Windows 和 Linux 提示系统要求，不支持开启或申请权限。

在 Mac 上打开开关后，`ComputerUsePermissions` 在同一插件下展示一组「macOS 系统权限」。无需等插件重启。辅助功能用于点击、滚动和键盘输入，屏幕录制用于截取目标窗口画面发送给当前模型服务。每项独立显示「已允许」或「去授权」。只有点「去授权」才向 macOS 申请对应的一项，若仍未允许则显示该项的系统设置路径。

进入已开启的插件行、应用重新获得焦点或点击「重试」时，调用 `computerUse.permissions({})` 读取两项状态。旧结果不覆盖新结果，离开后不再检查，不做定时轮询。系统授权独立于[设置里的应用授权重置](front-设置页规范.md#7-工具)。模拟页 `?mock=computer-use&plugin=off&permissions=none` 用于检查开关和重启前的申请，`permissions=accessibility` 或 `permissions=screenRecording` 表示已允许其中一项，省略时两项都已允许。

「操控电脑」已开启且已加载时，在同一插件行下显示「显示操作光标」开关和「下次选窗生效」标记，搜索「光标」可定位。偏好存入 `tools.computerUseVisualCursor`，缺省开启，只有本机桌面可以更改。操作光标仅为本机提供视觉反馈。后台目标被遮挡时不在上层窗口显示光标。修改偏好无需重启，保留当前授权、输入与截图行为。读取失败时保留主开关并提供重试，保存失败时提示错误并保留原值。

**读取。** 读自写插件包的接口在本机服务里先于 Harness 注册，Harness 没起来时服务直接读磁盘，所以只要服务连得上，这一页就能读到自写插件包；读失败写"读取自写插件包失败，请重试。"加重试按钮，读取中写"加载自写插件包中…"。

**立即重启**（`RestartAppButton`，xs `Button`）：没有运行中的会话时直接重启；有的话先弹确认"立即重启？"，说明"有 N 个会话正在运行，重启会停止它们。"，确认按钮"重启"。重启的是本机服务（`host.restart`），窗口不关，主进程等服务重新起来后自动重连；失败时行内写"重启失败，请重试。"。审批卡和这一页共用这个按钮。

**启动回退提示**（`PluginFallbackToast`）：应用启动后发现发生过回退，在主界面底部居中给一条一次性的胶囊提示，写回退标题，右侧"查看"打开扩展页；12 秒后自动消失。同一条回退记录只提示一次（记录的时间存在本机浏览器存储里，存不了就下次再提示）。

**扩展 › Skills 列表的来源标签**（`SkillsSection`）：每个 Skill 名后面的小胶囊写「范围 · 来源」。上下文文件包带来的 Skill，来源是 `package:<包名>`，写成「插件包 <包名>」，范围按「用户」算；这类 Skill 的文件在包目录里，不在用户目录，所以不能在这里卸载。

颜色、字号、开关、按钮都用 token 和 `Switch`、`Button`，不写死颜色。

## 不做

- 不做 tab 拖动换区、底部 terminal / panel region（应用不内置终端）、多编辑区 grid、右侧 rail、移动端独立导航模型（移动端见 [front-web-pwa客户端规范.md](front-web-pwa客户端规范.md)）。
- 不把 Trajectory 当右侧对象 Tab。
- SplitView 不假定左侧一定是 session sidebar、右侧一定是 preview；将来若做 dock 拖动，另设计 workspace layout model，不要把当前 resize 偏好伪装成 dock tree。紧凑覆盖层是 viewport 降级策略，不是 docking 规则。

## 验收点

- 右栏打开后中间区不过窄、标题不折行失控、Composer 不被挤坏。
- 左展开 / 左隐藏 / 紧凑覆盖 / 右开 / 右关 五种状态消息流都完整可用。
- 拖分隔条宽度稳定，窗口 resize 后落在边界内；`480 / 820 / 1120 / 1440px` 下无不可达入口或横向破版。
