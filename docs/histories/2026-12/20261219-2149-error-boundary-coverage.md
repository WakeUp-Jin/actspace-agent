## [2026-12-19 21:49] | Task: 补齐错误边界：会话里的每一轮、主栏、侧栏、Web 端

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 补齐错误边界：主对话区、侧栏、Web 端

前端第一批修复给桌面端加了错误边界，只包了四处（整窗、右侧面板的标签内容、设置页的内容区、单条回复的 Markdown），剩下的登记成了技术债：主对话区和侧栏里渲染抛错会落到整窗那一层，整个界面换成「界面出错了」；Web 端没有错误边界，抛错是空白页。这是用户选中的后续之一。

### 🛠 Changes Overview

**Scope:** `apps/desktop/src/renderer`（`TurnView`、`Sidebar`、`WorkbenchLayout`、新文件 `workbench/MainBoundary.tsx`、测试）、`apps/web/src`（`App`、新文件 `ui/ErrorBoundary.tsx` 和 `app/AppCrashScreen.tsx`、测试）、文档。

**Key Actions:**

- **会话里每一轮两层**（`conversation/TurnView.tsx`）：提问一层，提问以下的部分（过程、最终回复、轮尾、回复操作）一层。后者原来直接写在 `TurnView` 里，拆成了 `TurnReply` 组件，渲染时抛的错才落在包它的那一层里。出错时原位显示「这条消息显示出错了」或「这一轮的回复显示出错了」、「重试」和收起的「详情」，和回复的文字同一条左边缘。另一部分、其他轮次、输入框照常。
  - 外层的 `<section>` 没动，轮次导航登记的元素一直有效。
  - 这一轮的消息变了就自动重试。还在流式输出的一轮不逐帧重试，结束时重试一次。
  - 主对话区、Space 标签、侧边对话、子 Agent 面板用的是同一个 `TurnView`，都生效。
- **主栏一层**（`workbench/MainBoundary.tsx`，`WorkbenchLayout` 用它包主栏的内容）：会话、Space、名册、扩展、Harness 自进化哪一页渲染抛错，主栏显示「这一页出错了」，侧栏、标题栏、右栏照常。换页、换会话、换 Space、在会话和轨迹之间切换会自动重试。
- **侧栏两层**（`Sidebar.tsx`）：Space 列表、会话列表各一层，显示「Space 列表出错了」或「会话列表出错了」。上面的入口和底部的「设置」不在边界里，一直可用。会话列表的数据变了自动重试。
- **Web 端根部一层**（`apps/web/src/app/App.tsx`）：整页「界面出错了」、「重新加载」和收起的「详情」。不在首页时多一个「返回会话列表」。`apps/web` 不引用桌面端的源码，边界组件是它自己的一份（`ui/ErrorBoundary.tsx`，20 多行）。
- **测试**：桌面 `test/error-boundary.test.tsx` 从 11 条加到 19 条，Web 新增 4 条（`app/test/AppCrashScreen.test.tsx` 2 条、`test/app.test.tsx` 2 条）。
- **文档**：组件规范 §1 把「现在包了四处」改成一张表（位置、出错时显示什么、什么变了会自动重试）；中间消息区、左侧会话栏、工作台布局、Web / PWA 四份区域规范各补一段；新功能开发清单、发布记录、技术债跟着改。

### 🧠 Design Intent (Why)

- **按「出错时还剩什么能用」分层**：一轮坏了，别的轮次和输入框还在，可以接着问；时间线以外的东西坏了，侧栏还在，可以换一个会话；侧栏的一个列表坏了，另一个列表和入口还在。
- **流式期间不逐帧重试**：重试一次要把整轮的过程和回复重新渲染一遍，逐帧做的话，一个每次都抛错的回复会让每一帧的工作量都是整轮。做法和单条回复 Markdown 那一层相同：流式期间 `resetKey` 是一个固定值，结束时换成内容。流式期间也不做「内容变没变」的比较，每帧不多走一遍消息。
- **不活跃的一轮只在内容变了时重试**：`turn` 每次投影都是新对象，直接拿它当 `resetKey`，会话转空闲、编辑时变淡这些和内容无关的更新也会触发重试。所以比较的是 id、提问和消息块的引用，没变就沿用上一个对象。
- **没有在时间线外面再包一层**：`ConversationView` 自己渲染里的错误（分轮、横幅、轮次导航、吸顶提问）现在由主栏那一层接住，输入框跟着没了。在滚动区里包一层，重试后滚动容器是一个新元素，而 `use-conversation-scroll.ts` 的观察者还挂在旧元素上，贴底跟随会坏。要修得改高频路径上的那个 hook，这次没做，登记了技术债。
- **主栏的边界单独成文件**：`WorkbenchLayout.tsx` 改之前 528 行，已经超过 500 行。边界写在里面要再加十来行，单独成文件后只加 4 行。它原来没登记，这次补进了技术债的文件行数那一行。
- **轮次级的文案用「显示出错了」**：「这一轮出错了」读起来像任务失败了。任务其实照常跑完，只是这一块画不出来。
- **Web 的边界放在 `App` 里，不放在入口**：`App` 自己的主题 effect 在首屏抛错时照样执行，出错页的深浅色是对的；也能直接在测试里渲染 `App` 来验。
- **Web 的「返回会话列表」**：任务原话里没有这一项。出错的那一页重新加载后地址不变，还会再错一次；装成 PWA 后没有地址栏，只有「重新加载」的话用户出不去。首页出错时不显示它（回去的还是这一页）。

### 验证

- **单测**：桌面全量 349 个文件、3974 条通过；Web 39 个文件、203 条通过。两端 `pnpm typecheck`、`pnpm lint` 通过。
- **变异**（都已还原）：
  - 去掉提问那一层、`resetKey` 直接用 `turn`、去掉会话列表的 `resetKey`、主栏的 `resetKey` 写死：正好对应的 4 条失败。
  - 三个源文件还原成没有新边界的版本：新加的 8 条全部失败，原有的 11 条通过。
  - 去掉流式判断：流式那一条失败。
  - 去掉 Web `App` 里的边界：Web 新加的两条集成用例失败。
- **Chrome（桌面端 renderer 加 mock 数据）**：只用于验证的构建里，给五处各塞一个按开关抛错的钩子（不改仓库文件）。浅色、深色 × 1440、480 宽共 20 组：
  - 一轮的回复出错：只有这一处占位，这一轮的提问、下一轮的回复都在，输入框能输入；点「重试」原因还在时仍是占位；展开详情没有横向溢出。
  - 一轮的提问出错：它下面的回复还在。
  - 主栏出错：侧栏、标题栏在；换到另一个会话恢复；换回来再次出错，出错次数只加一，没有循环重试。
  - 会话列表、Space 列表出错：另一个列表、上面的入口、「设置」都在；详情展开后不超出侧栏；原因消失后点「重试」恢复。
  - 流式回放：流式期间隔 1.5 秒采 4 次，边界记的出错次数一直是 3；结束后变成 4。
- **Electron（Linux，Xvfb，空的数据目录）**：主栏出错时只换掉主栏，没有落到整窗，侧栏的入口和「设置」在；点「重试」原因还在时仍是占位；点「扩展」恢复；重新加载后正常。会话列表出错时输入框能输入，原因消失后点「重试」恢复。Space 列表出错时会话列表在。
- **Chrome（Web 端）**：浅色、深色 × 390×844、1280×800 共 4 组。别的页出错时两个按钮，高 44px，「详情」可点高度 46px；展开详情时标题不移动，没有横向溢出；「返回会话列表」回到 `/` 后正常显示；首页出错时只有「重新加载」，点了之后地址不变，仍是出错页。
- **体积**：`pnpm build` 后桌面首屏 JS 1727.51 kB（改之前 1725.92，上限 1780），Web 592.92 kB（改之前 591.54，上限 610），`pnpm check:bundle-size` 通过。
- **工程检查**：`pnpm check:docs`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`npm run ci`。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 每一轮的那两层没在真实 Electron 里验：空的数据目录里没有会话，也没有可用的模型。它们和主栏、侧栏那几层用的是同一个边界组件，Chrome 里跑的是同一份 renderer 代码。
  - Web 端的整页兜底没在手机浏览器和装成 PWA 之后验。
  - macOS、Windows 都没验。
- **遗留**（登记在 `docs/exec-plans/tech-debt-tracker.md`「renderer / 错误边界覆盖」）：
  - 时间线里轮次以外的部分抛错，换掉的是整个主栏，输入框也不在了。
  - Space 工作台里面没有自己的边界：标签内容抛错换掉整个主栏，在 Space 里切标签不会自动重试；Space 右栏抛错落到整窗。
  - Web 只有根部一层。
  - 懒加载的分块加载失败时，局部的「重试」没有用。
- **顺带看到、没有动**：`settings/models/ConnectionDetailPage.tsx` 506 行，超过 500 行，技术债里没登记。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/conversation/TurnView.tsx`、`components/Sidebar.tsx`、`components/WorkbenchLayout.tsx`、`components/workbench/MainBoundary.tsx`（新）
- `apps/desktop/src/renderer/test/error-boundary.test.tsx`
- `apps/web/src/app/App.tsx`、`apps/web/src/app/AppCrashScreen.tsx`（新）、`apps/web/src/ui/ErrorBoundary.tsx`（新）
- `apps/web/src/app/test/AppCrashScreen.test.tsx`（新）、`apps/web/src/test/app.test.tsx`
- `docs/design-docs/frontend/`：`front-组件与交互模式规范.md`、`front-新功能开发清单.md`、`front-中间消息区规范.md`、`front-左侧会话栏规范.md`、`front-工作台布局与面板交互规范.md`、`front-web-pwa客户端规范.md`
- `docs/releases/feature-release-notes.md`、`docs/exec-plans/tech-debt-tracker.md`
