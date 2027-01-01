# 工作台布局与面板交互规范

管聊天态工作台的分栏、面板宽度、顶部 chrome 让位和折叠恢复。窗口控制按钮与整体视觉见 [front-视觉token规范.md](front-视觉token规范.md)。

## 结构

- 默认首屏两栏：左侧会话栏 + 中间聊天区；右侧对象面板按需打开，打开后三栏。
- 中间聊天区是优先保护的主工作区。左右面板都可拖宽，空间不足时先让位给中间区。
- 左侧会话栏只有 `expanded / hidden` 两态，没有 icon rail。隐藏态不占宽度，由窗口 chrome 左上角按钮重开。
- macOS 隐藏系统标题栏，左栏为系统窗口按钮留出空间。Windows 和 Linux 使用原生标题栏与窗口按钮，默认收起菜单栏。工作台左上操作组从距左边 16px 开始，macOS 保留 86px 避让原生窗口按钮。首窗尺寸与最小尺寸均受主屏可用工作区限制，避免缩放后操作区落到屏幕外。
- SplitView 自研（`components/SplitView.tsx`），工作台面板语义不直接绑定通用 splitter 依赖。底座负责宽度、拖拽、最小宽度、折叠恢复、窗口变化后的校正；工作台层（`WorkbenchLayout.tsx`、`workbench/use-panel-layout.ts`）负责左 expanded/hidden、紧凑覆盖层、右 open/closed 和各区内容。
- Space 标签（见[多智能体协作界面规范](../多智能体协作/front-space-V1-界面规范.md)）用同一套分栏：右栏是 Space 自己的六个面板加会话面板，窄窗口沿用下面的 880px 阈值（并排放不下才变覆盖层），没有单独的 1180 / 900 断点；Space 设置页、名册页整页替换中栏，不显示右栏。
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
- 顶部左侧是会话标题；标题前一个 icon-only 按钮在 Chat 与 Trajectory 主视图间切换（只切换当前会话中心内容，不持久化 tab；动态 tooltip / aria label）。右侧是 Environment（规则见 [front-environment-and-git-actions.md](front-environment-and-git-actions.md)）；对象菜单与右栏开关只属于右栏。左列承载 Sidebar 折叠与会话历史 Back / Forward，顶部不重复渲染 Search。
- 顶部会话标题单行显示，最宽 `--window-chrome-title-max-width`（420px，和标题悬停预览卡同宽），超出省略；短标题保持自然宽度，窄窗时标题先收缩给中间栏操作让位，右列按钮不被挤压。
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
- Review 内部的布局、宽度阈值、范围和选项见 [Review 变更来源](../core-review-change-sources.md)。切分支、提交和推送见[环境与 Git 操作](front-environment-and-git-actions.md)。

## 扩展页

`extensions` 是独立主区视图，入口在侧栏主操作区（顺序见[左侧会话栏规范](front-左侧会话栏规范.md)）。它复用 WindowChromeBar 与 SplitView，主区预留 `--window-chrome-strip-height`，保持会话侧栏可用，隐藏右侧对象区、右栏开关和会话历史前后按钮；返回聊天后恢复已有右栏状态；窄窗选择扩展入口自动关闭侧栏覆盖层。设置页继续整页接管，不塞进三栏。页内规则见[扩展页规范](front-扩展页规范.md)。

## 不做

- 不做 tab 拖动换区、底部 terminal / panel region（应用不内置终端）、多编辑区 grid、右侧 rail、移动端独立导航模型（移动端见 [front-web-pwa客户端规范.md](front-web-pwa客户端规范.md)）。
- 不把 Trajectory 当右侧对象 Tab。
- SplitView 不假定左侧一定是 session sidebar、右侧一定是 preview；将来若做 dock 拖动，另设计 workspace layout model，不要把当前 resize 偏好伪装成 dock tree。紧凑覆盖层是 viewport 降级策略，不是 docking 规则。

## 验收点

验收：左展开、左隐藏、紧凑覆盖、右开、右关五种状态下消息流都完整可用；`480 / 820 / 1120 / 1440px` 下无不可达入口或横向破版。
