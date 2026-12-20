## [2026-12-20 16:19] | Task: 切换会话：用户消息挂载时不再读布局，写完的回复不重复分块

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 切换会话的卡顿：去掉重复的 Markdown 解析

来自前端审计，是用户选中的后续之一。审计的判断是：每条回复渲染时解析两遍（整条解析一遍找块的边界，再每块各解析一遍），去掉重复的那一遍。

### 🛠 Changes Overview

**Scope:** `apps/desktop/src/renderer`（`components/messages/UserMessage.tsx`、`markdown-blocks.ts`、`MarkdownProse.tsx`，`components/conversation/TurnView.tsx`、新文件 `entry-animation.ts`，测试）、`scripts/perf-guards.json`、文档。

**Key Actions:**

- **用户消息挂载时不读布局**（`UserMessage.tsx`）：原来每条用户消息在 layout effect 里读一次 `scrollHeight`，判断要不要折叠。改成所有用户消息共用一个 `ResizeObserver`（`observeContentOverflow`），浏览器排完版之后才量，视口外的轮等滚到附近才量。量到之前按折叠高度排版、没有渐隐遮罩、不可点；量完之后和原来一样。
- **写完的回复的分块结果按内容缓存**（`markdown-blocks.ts` 的 `splitSettledMarkdown`）：挂载时就已经写完的回复走缓存，切回打开过的会话时不再为了切块把每条回复整条解析一遍。键是回复全文，上限 200 万字符，超出时淘汰最久没用的，单条超过上限的不存。正在写的回复不进缓存。
- **入场动画只在消息刚挂载时播**（新文件 `conversation/entry-animation.ts`，`TurnView.tsx` 挂载时登记）：一轮挂载约 300 毫秒后，当时已有、还没开始播的行关掉 `animation`。打开会话时看得见的几轮、新发的消息、新来的回复、展开的过程照常入场。为什么要加这一项见下面。
- **测试**：`user-message.test.tsx` 加 3 条，原有 4 条各加一步「浏览器排完版」，断言没动；新文件 `chat-markdown-split-cache.test.tsx` 2 条；`render-caches-bounded.test.tsx` 加 1 条；新文件 `turn-entry-animation.test.tsx` 7 条。
- **守卫登记**：`scripts/perf-guards.json` 新增 `user-message-no-mount-layout`、`settled-markdown-split-cache`、`entry-animation-settled-per-frame` 三条，共 8 条用例。
- **文档**：性能约定第 7 条加一条规则；新功能开发清单第 5 节加一条；中间消息区规范的「用户消息」加一条、新增「入场动画」一节；聊天区 Markdown 渲染规范第 6 节加一条；性能待办加「切换会话」一节六项、「已完成」加一行；学习沉淀一篇。

### 🧠 Design Intent (Why)

- **先量再改，主因不是审计说的那一处。** 50 轮的会话切回来，从点击到下一帧是 400 毫秒。CPU profile 里重复的那一遍分块约 50 毫秒。另外有一项随轮数线性增长：布局，20 / 50 / 100 轮是 26–27 / 63–64 / 126–128 毫秒。每一轮是 `content-visibility: auto`，视口外的轮本来不用排版，但每条用户消息挂载时读一次 `scrollHeight`，浏览器只能把它所在的那一轮当场排出来，有多少轮就排多少次。拆开量（50 轮）：只去掉这次读取，400 → 304–312 毫秒；分块缓存在切回来时再少约 45 毫秒。
- **为什么用 `ResizeObserver`。** 它在排版之后通知，被跳过渲染的子树等被渲染出来才通知，刚开始观察的元素只要尺寸不是零就先通知一次，正好是「用到时才量」。所有用户消息共用一个，和已有的 `overflow-observer.ts` 是同一种做法。
- **缓存键用内容本身，和性能约定第 5 条的字面说法不一样。** 那一条说键用版本号，不要用整份内容算哈希。这里 `MarkdownProse` 只拿到内容；消息对象每次切换都重新投影，没有稳定的身份可以当键；查一次是一次字符串哈希加比较，远小于一次解析。上限按字符数算。
- **为什么要动入场动画。** 原来那次读取顺带把视口外各轮的样式也算了，每一行的入场动画在挂载时就建好，用户还没看到就播完了，所以往上翻历史时旧消息不会淡入。去掉读取之后，动画要等这一轮第一次被渲染出来才开始，旧消息会当着用户的面再淡入一遍。这是这次改动带来的回归，在同一个 PR 里修掉。
- **为什么只关「还没开始播」的行，而不是到点全关。** 试过到点全关：打开时看得见的行会在淡入结束后约 40 毫秒变一下。原因是播完的入场动画（`both` 填充）让行一直留在单独的合成层里，层里的文字是灰度抗锯齿；把动画关掉，行退出合成层，文字变成次像素抗锯齿。只关没开始播的行，播过动画的行和原来逐像素相同，流式输出的那一行也不受影响。
- **也试过、没采用的两种**：给行加 `animation-delay: -1s`（同样会让行退出合成层，还留着动画对象）；挂载时强制只算样式、把动画照原样提前建出来（为了保留一个偶然行为特意建 1,000 个看不见的动画）。
- **没在这里做的**：另外两处挂载时读布局（`SubagentMessageCard.tsx`、`ToolLogLine.tsx`）、每块渲染结果的缓存、第一次打开时的两遍解析。都登记在性能待办「切换会话」一节。

### 验证

测法：渲染端生产构建加浏览器 mock，headless Chrome 157；两个合成的长会话来回切换，每轮一问一答，回复约 900 字，带标题、列表、代码块、表格和引用。改前改后交替各量 2 次，每次取 11 次切换的中位数。单位毫秒。

| 轮数 | | 切回打开过的会话：点击到下一帧 | 其中脚本 | 布局 | 样式重算 | 最长的长任务 | 第一次打开另一个长会话 |
|---|---|---|---|---|---|---|---|
| 20 | 改前 | 184–200 | 121–131 | 26–27 | 29 | 167–172 | 200–216 |
| 20 | 改后 | 136–152 | 105–111 | 10–11 | 22–25 | 103–110 | 184 |
| 50 | 改前 | 400 | 272–276 | 63–64 | 60–62 | 383 | 448–472 |
| 50 | 改后 | 256–264 | 226 | 10–11 | 42–43 | 225–226 | 368–384 |
| 100 | 改前 | 752–784 | 520–534 | 126–128 | 115–116 | 724–758 | 800–880 |
| 100 | 改后 | 464–472 | 427–429 | 11–12 | 75–79 | 424–428 | 576–584 |

- 切回打开过的会话：20 轮约 −25%，50 轮约 −35%，100 轮约 −39%。布局不再随轮数涨。
- 流式的附带效果（500 轮历史，同一条约 3,800 字的回复流约 14 秒，改前改后交替各 2 次）：冷启动打开到回复出现第一段文字 3,286–3,357 → 2,308–2,328 毫秒；流式期间主线程总时间 5,126–5,231 → 3,888–4,059 毫秒，其中样式重算 640–660 → 241–249、布局 611–622 → 421–432；0 轮不变（1,801–1,839 对 1,815–1,863）。这个效果只在历史轮还没被渲染过时有：打开后先把历史滚一遍再流式，主线程总时间是 4,812–5,125 对 4,749–4,933（慢速滚）、4,469–4,538 对 4,585–4,591（极快滚），两边一样。
- 和同一批的「流式时轮次导航和提问条不再整份重算」（#198）合在一起量（两个分支合并后的构建，四种构建交替各 2 次，同样是 500 轮历史、历史轮没被渲染过）：流式期间主线程总时间 main 5,183–5,483、只有 #198 3,811–3,973、只有这一项 3,851–3,895、两项都有 2,774–2,794 毫秒；0 轮约 1,800 毫秒。
- 流式时贴底跟随：逐帧量视口离底部的距离，改前改后各 2 次，落后的帧数（约 973 帧里 109–110 帧）和落后距离的分布相同。
- 入场动画（浏览器里逐帧读不透明度）：50 轮的会话打开 3 秒后跳到顶部，第 1 轮两行从第一帧起就是不透明的，和 main 一样（不加这一项时会从 0 淡入 260 毫秒）；刚打开时最后一轮照常淡入；新发一条消息，提问和回复都照常淡入。500 轮的会话打开 1.5 秒后 1,000 行里 994 行关掉了入场动画，`document.getAnimations()` 18 个（main 上 1,002 个）。
- 和 main 逐像素对比（30 轮，会话区截图）：刚打开、回到底部时像素相同，合成层数相同。滚到顶部、三分之一处时约 3.6 万、3.2 万个像素不同，都在文字上：main 上这些行各占一个合成层、文字是灰度抗锯齿，现在不占层、文字是次像素抗锯齿。在 main 上手工关掉这些行的动画之后，两边像素相同，所以版面没有变。
- 用户消息的折叠：每 3 轮一条 12 行的长提问，检查哪些消息量过、折叠、展开、点外面收起、滚到历史轮、窗口变宽变窄；往上每次滚 400 像素，逐步比较滚动高度和视口顶部是哪一轮。改前改后一致。
- 变异验证：用户消息和分块缓存 8 处、入场动画 10 处分别改回去或改错，每一处都有对应的用例失败。
- `pnpm --filter @actspace/desktop typecheck`、`pnpm lint`、`pnpm check:perf-guards`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`pnpm check:startup-budget --renderer`、`pnpm check:docs` 通过；全量 `pnpm test` 见 PR。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 没有在 Electron 里量时间。数字来自浏览器 mock，只看量级。
  - 合成的会话是纯问答，没有工具调用、子智能体来信、图片。
  - 文字抗锯齿的差别只在 Linux 上的 Chrome 157 看过。macOS、Windows 上历史轮的文字和打开时看得见的几轮是不是一致，没看过。
- **和 main 相比还剩的差别**：
  - 用户消息的渐隐遮罩和可点状态比首帧晚一帧出现；卡片宽度变了会重新量，原来不会。
  - 打开会话后 300 毫秒之内就滚到的历史轮，会完整淡入一次（main 上是播剩下的部分）。
  - 没播过入场动画的历史轮不再各占一个合成层，见上面的逐像素对比。
- **遗留**（都登记在 `docs/exec-plans/perf-backlog.md` 的「切换会话」）：
  - C1 每块 Markdown 的渲染结果没有缓存，待拍板。
  - C2 第一次打开时每条回复还是解析两遍。
  - C3 切换时把全部轮一次挂载。
  - C4 另外两处挂载时读布局。
  - C5 样式重算还在跟着轮数涨，来源没查。
  - C6 入场动画播完之后行一直留在合成层里，待拍板。
  - 发布记录没有在这个 PR 里改，和同一批的其他 PR 一起补。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/messages/UserMessage.tsx`
- `apps/desktop/src/renderer/components/messages/markdown-blocks.ts`
- `apps/desktop/src/renderer/components/messages/MarkdownProse.tsx`
- `apps/desktop/src/renderer/components/conversation/TurnView.tsx`
- `apps/desktop/src/renderer/components/conversation/entry-animation.ts`
- `apps/desktop/src/renderer/test/user-message.test.tsx`
- `apps/desktop/src/renderer/test/chat-markdown-split-cache.test.tsx`
- `apps/desktop/src/renderer/test/render-caches-bounded.test.tsx`
- `apps/desktop/src/renderer/test/turn-entry-animation.test.tsx`
- `scripts/perf-guards.json`
- `docs/coding-standards/perf-memory-conventions.md`
- `docs/design-docs/frontend/front-新功能开发清单.md`
- `docs/design-docs/frontend/front-中间消息区规范.md`
- `docs/design-docs/frontend/front-聊天区Markdown渲染规范.md`
- `docs/exec-plans/perf-backlog.md`
- `docs/learnings/2026-12/layout-reads-at-mount-defeat-content-visibility.md`
- `docs/learnings/README.md`
- `docs/histories/2026-12/20261220-1619-session-switch-no-mount-layout.md`
