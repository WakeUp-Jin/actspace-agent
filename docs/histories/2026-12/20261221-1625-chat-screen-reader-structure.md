## [2026-12-21 16:25] | Task: 聊天页给读屏软件加每轮的标题、运行结束和等待确认时的播报

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 前端审计后续项：聊天页给读屏用户加每轮的标题和新回复的播报。

审计的原话是「聊天页没有标题和实时播报，读屏用户很难用」，建议「每轮加一个视觉隐藏的标题；消息列表加 `role="log"`，只在回复结束时播报一次」。

### 🛠 Changes Overview

**Scope:** `apps/desktop/src/renderer`（会话区、窗口标题栏、审批卡、Markdown 渲染、基础组件）、`docs`

**Key Actions:**

- **每轮的标题**（`conversation/TurnView.tsx`）：提问前一个看不见的二级标题，回复前一个三级标题。历史加载全了写「第 N 轮的提问」「第 N 轮的回复」，编号和轮次导航一致；没有可靠编号时（更早的历史没加载、侧边对话、Space 里的对话）写「提问」「回复」；后台任务通知唤醒的写「通知」，子智能体来信唤醒的写「来信」。
- **会话标题是一级标题**（`WindowChromeBar.tsx`）：标题能点开会话详情的那个分支原来只是一个按钮，现在外面包一层 `h1`。
- **回复正文里的标题往下排**（`messages/markdown/components-map.tsx`、`contexts.ts`）：Markdown 的 `#`、`##`、`###` 用 `aria-level` 报成四、五、六级，再深的并到六级。标签不变。往下排几级由 `HeadingOffsetContext` 给，`TurnView` 设成 3；不在轮次里的 Markdown 不加。
- **播报区**（新增 `components/ui/LiveAnnouncer.tsx`，挂在 `main.tsx`）：全应用共用一块看不见的 `role="status"` 区域，`useAnnounce()` 念一句。只留最新的一句，7 秒后清掉。
- **一轮结束时念一句**（新增 `conversation/turn-announcement.ts`、`use-turn-announcement.ts`；接在主会话、侧边对话、Space 里的对话三处）：同一个会话从运行转到空闲时念一次。最后是最终回复念「回复完成：」加回复的文字（去掉 Markdown 标记，最多取源码前 2000 个字符），失败念「运行失败：」加错误，停止念「已停止」，没有回复念「运行结束」。
- **审批卡出现时念一句**（`messages/ApprovalParts.tsx` 的 `ApprovalCard`）：「等待确认：」加标题行上显示的动词和目标。
- **测试**：新增三个文件 42 个用例（`turn-announcement.test.ts` 16 个、`live-announcer.test.tsx` 5 个、`chat-screen-reader.test.tsx` 21 个）。
- **文档**：中间消息区规范加「读屏结构」一节；组件与交互模式规范、新功能开发清单各加一条 `useAnnounce()` 的用法；发布记录；技术债登记两行。

### 🧠 Design Intent (Why)

- **没有照审计的建议给消息列表加 `role="log"`。** `log` 是「有新内容就念」。消息列表在流式时每一批文字、每一条工具行都在变，加了之后读屏软件会一直排队念半句话；把它设成只在结束时才生效，又要在运行中反复改属性，各家读屏软件对中途改 `aria-live` 的处理不一致。所以改成列表本身不是播报区，另外放一块一直在页面上的播报区，等结果定下来再往里写一句。ChatGPT 和 VS Code 的聊天面板也是回复完成后整段念一次。
- **审计说「整个页面上 0 个 `aria-live`」，这是它量的那一页当时的情况，不是整个代码库的情况。** 源码里原来就有 10 处 `aria-live`（会话区里是等模型的那一行、「正在压缩」、Mermaid 预览的缩放比例），`role="status"`、`role="alert"` 也各有几十上百处。缺的是「这一轮跑完了」和「Agent 在等你确认」这两件事没有人念，这次补的是这两件。
- **标题放在提问卡片和 `.message-flow` 外面。** `.message-flow` 按相邻关系加间距，多一个子元素就多一段；回复批注按回复根元素里的文字算偏移，标题进去了偏移就错。标题带 `select-none`，拖选复制不带进剪贴板。
- **正文标题往下排是在浏览器里看到问题后加的。** 回复里写的 `##` 和「第 N 轮的提问」都是二级，按二级标题跳会停在回复正文里。改标签会动到 `markdown.css` 按标签给的样式，所以只改 `aria-level`。
- **念过的话 7 秒后清掉。** 播报区排在页面最后，留着的话读屏软件读到页面末尾会把上一句再念一遍。读屏软件在内容换上去的那一刻就取走了文字，之后清掉不影响它念完。React Aria 的做法也是 7 秒。
- **审批卡念的是标题行上显示的文字，不另外拼一份。** 脱敏和截短都和看到的一致，新增一种审批卡时不用再想念什么。
- **结束播报只看「同一个会话从运行变成空闲」。** 打开已经结束的会话、切换会话、离开一个还在跑的会话都不念，否则每次切会话都要听一遍旧回复。
- **播报通道放进 `components/ui/`。** 以后别处要念一句（后台任务完成、导出完成）走同一块区域，不会出现几块区域互相打断。

### 验证

- **三个新测试文件**：42 个用例通过。
- **变异检查**：把实现改坏 21 处（去掉标题、标题不带 `select-none`、正文标题不往下排或不封顶、切换会话也播、流式中也播、审批卡不播、播报区不清空、插件修改的结果行算这一轮的结果等），每一处都有用例失败。第一遍有一处没有用例失败（结果行那一处），补了一条「失败之后跟着结果行，仍然念运行失败」。
- **浏览器里核对**（渲染端开发服务加浏览器 mock，headless Chrome 157，可访问性树用 CDP 的 `Accessibility.getFullAXTree` 取）：
  - 标题：长会话的二级标题是「第 35 轮的提问」到「第 40 轮的提问」；Markdown 场景的二级标题只有「第 1 轮的提问」，正文标题在五、六级。
  - 流式回放：流式过程中播报区是空的，结束后念一次（1157 个字符，开头是「回复完成，内容较长，只念开头：」），7.0 秒后清空，清空后这块区域还在可访问性树里；停在运行态的场景一直不念。
  - 审批：Bash、前缀授权、脚本、借手、插件修改等九种卡片，出现时各念一次。
  - 模态对话框打开时，别的内容被设成 `aria-hidden`，播报区没有，在可访问性树里仍是 `live: polite`。
- **画面没有变化**：8 个 mock 场景 × 浅色、深色（1440×900）、480×800 窄窗 × 底部和顶部，48 张截图，改前拍两遍、改后拍一遍。两遍基线之间本来就不一致的有 3 张：`plugin-edit` 场景默认选中哪个会话不固定（浅色的底部和顶部两张），长会话窄窗顶部有 10 个像素的抖动。改后的 48 张里，46 张和至少一遍基线逐像素一致；剩下 2 张是 `plugin-edit` 的窄窗，这一遍选中了另一个会话，单独重拍 4 次，选中的会话和基线相同，逐像素一致。各场景的文档高度和消息区 `scrollHeight` 和基线相同。
- 类型检查、`pnpm lint`、桌面端和全仓库测试见 PR。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 没有用真实的读屏软件听过。云端机器上没有 NVDA、JAWS、VoiceOver，上面核对的是 Chrome 给辅助技术的可访问性树和播报区里的文字。播报区整段替换、`h1` 上的 `aria-label`、标签上的 `aria-level` 各家读屏软件具体怎么念，没有验证。建议在 Windows（NVDA）和 macOS（VoiceOver）上各走一遍：按标题跳、发一条消息听结束播报、触发一次审批。
  - 没有在 Electron 窗口里看，都是浏览器 mock。
- **遗留**（都登记在 `docs/exec-plans/tech-debt-tracker.md` 的「Desktop 前端组件遗留」）：
  - 视口外还没渲染过的轮不在可访问性树里。每一轮是 `content-visibility: auto`，Chrome 不把没渲染过的内容给辅助技术：40 轮的会话打开时只有最后 6 轮有标题，把最靠上的标题滚进视口，前面再多出 5 轮左右。这是原来就有的性质（正文本来也不在），不是这次引入的。更早的轮靠滚动或轮次导航的按钮去，点了之后焦点还留在按钮上；消息区窄于 640px 时没有轮次导航。
  - 播报不能关。
  - 队列里还有下一条时，上一条结束的那一刻界面没有回到空闲，上一条可能不念。
  - 后台会话跑完不念，只有当前打开的会话念。
  - `apps/web` 是另一套组件，没有这些。
  - **和这次改动无关、顺带发现的**：流式输出时贴底跟随偶尔在中途停掉。480×800 的窗口里放 Markdown 流式回放，main 上 20 次出现 1 次。原因和后续动作见技术债表「renderer / 贴底跟随」一行。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/ui/LiveAnnouncer.tsx`（新增）
- `apps/desktop/src/renderer/components/conversation/turn-announcement.ts`（新增）
- `apps/desktop/src/renderer/components/conversation/use-turn-announcement.ts`（新增）
- `apps/desktop/src/renderer/components/conversation/TurnView.tsx`
- `apps/desktop/src/renderer/components/conversation/turns.ts`
- `apps/desktop/src/renderer/components/ConversationView.tsx`
- `apps/desktop/src/renderer/components/WindowChromeBar.tsx`
- `apps/desktop/src/renderer/components/messages/ApprovalParts.tsx`
- `apps/desktop/src/renderer/components/messages/markdown-blocks.ts`
- `apps/desktop/src/renderer/components/messages/markdown/components-map.tsx`
- `apps/desktop/src/renderer/components/messages/markdown/contexts.ts`
- `apps/desktop/src/renderer/components/right-panel/side-chat/SideChatView.tsx`
- `apps/desktop/src/renderer/components/space/session/SpaceSessionView.tsx`
- `apps/desktop/src/renderer/main.tsx`
- `apps/desktop/src/renderer/styles/electron.css`
- `apps/desktop/src/renderer/test/chat-screen-reader.test.tsx`（新增）
- `apps/desktop/src/renderer/test/live-announcer.test.tsx`（新增）
- `apps/desktop/src/renderer/test/turn-announcement.test.ts`（新增）
- `docs/design-docs/frontend/front-中间消息区规范.md`
- `docs/design-docs/frontend/front-组件与交互模式规范.md`
- `docs/design-docs/frontend/front-新功能开发清单.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/releases/feature-release-notes.md`
- `docs/histories/2026-12/20261221-1625-chat-screen-reader-structure.md`
