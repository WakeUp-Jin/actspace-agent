## [2026-12-22 09:40] | Task: 主会话区只挂载末尾 20 轮，顺带修往上翻历史时的滚动锚定失效

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 227 的合并有冲突，你解决一下，然后我来合并。合并完成之后，BCDEF 都可以考虑来做。

来自前端审计的 E「长会话窗口化」，对应性能待办的 L2（已挂载的轮数本身）和 C3（切换时把全部轮一次挂载）。两项原来都写着「结构性改动，先单独做实验量收益」。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（`src/renderer/components/conversation/`、`components/messages/`、`scripts/test-conversation-scroll.mjs`）、`scripts/`（`check-frontend-design-tokens.mjs`、`perf-guards.json`）、`docs/`

**Key Actions:**

- **挂载范围**（新文件 `conversation/mounted-turns.ts`、`conversation/use-mounted-turns.ts`）：已加载的轮里只挂载从某一轮到末尾的一段。状态是 `{ sessionId, firstId, openId }`，记的是轮的 id 不是下标，Host 往前补一页、回退删掉几轮之后不用改。打开、切换会话时是末尾 20 轮（`MOUNTED_TURNS`，和 Host 一页的轮数一样）。hook 在渲染期间把 id 换成下标，两个下标各记着上次的位置，没有前插和删除时不扫描。
- **什么时候挂回、收回**（`conversation/use-conversation-scroll.ts`）：
  - 离开底部往上翻，离已挂载内容的顶不到一屏（`max(240px, 视口高度)`）时挂回 5 轮（`MOUNT_STEP`），同步提交，按高度差把位置补上。已加载的都挂上之后，照旧在距顶 240px 内向 Host 要上一页。
  - 末尾一段比视口高出不到 80px 时自动往上挂，否则用户滚不出「离开底部」的条件。
  - 收回到末尾 20 轮：跟着底部时来了新的一轮、点回到底部、发送消息、切换会话。用户自己滚回底部不收回。
- **要用没挂载的轮时先挂上**：导航轨照旧列出全部已加载的轮，点到没挂载的轮先 `flushSync` 把它到末尾的轮挂上再滚（`navigateToTurn`）。批注的「定位」和草稿批注的「编辑」，原文解析不到时先把回复所在的轮挂上再解析（`useResponseAnnotationState.ts` 的 `resolveRangeForJump`）；已发送批注的卡片用新的 `canLocate` 判断能不能定位，回复已加载、只是没挂载时算能。
- **找当前轮、吸顶提问只在已挂载的轮里找**：`pickActiveTurnId` 多一个 `from` 参数，`useTurnNavigator`、`PinnedTurnPrompt` 把挂载的起点传进去。
- **挂回来的轮不播入场动画**：`TurnView` 多一个 `revealed`，挂载时调用 `entry-animation.ts` 新加的 `skipEntryAnimations`。
- **滚动锚定的修复**（单独一个提交）：用 `rise-in` 入场的四处消息行（提问、压缩分隔、子智能体来信、后台通知）和后台通知展开的正文，类名里加 `[overflow-anchor:none]`。`pnpm check:frontend-tokens` 多一条规则 `rise-in-without-overflow-anchor-none`。
- **测试**：
  - `mounted-turns.test.ts`（12 条，纯函数）、`use-mounted-turns.test.ts`（10 条）、`conversation-view-mounted-turns.test.tsx`（17 条，带假布局的组件用例：打开、往上翻、向 Host 要上一页的时机、跟着底部不挂回、填不满视口、收回、导航、批注、换会话、回退、入场动画）。
  - `response-annotation-state.test.tsx` 加了定位、编辑到没挂载的回复，`conversation-turns.test.ts` 加了 `pickActiveTurnId` 的 `from`。
  - 浏览器回归 `test:conversation-scroll` 多两段：视口上沿对到提问卡片中间，上面的一轮变高 100px 再变回去，卡片不能动；120px 一格翻到顶，每格位移等于滚轮距离、挂载的轮数只增不减、到顶时 40 轮，点回到底部后回到 20 轮。
- **守卫**：`scripts/perf-guards.json` 新增 `mounted-turns-bounded`（5 条用例，都数次数）。
- **文档**：`front-轮尾与导航规范.md` 新增「只挂载末尾一段」一节；`front-中间消息区规范.md`（入场动画、读屏结构）、`front-composer-file-mentions-and-response-annotations.md` §3.5、`perf-memory-conventions.md` §7、`front-新功能开发清单.md` §5、`front-视觉token规范.md` §13、`FRONTEND_VERIFICATION.md`（场景表、回归脚本说明）；`perf-backlog.md`（L2、C3 移到已完成，新登记 L3、L4、C7，C5、C6 补了一句）；`tech-debt-tracker.md` 两行；发布记录；一篇学习沉淀。

### 🧠 Design Intent (Why)

**为什么是「只挂载末尾一段」，不是完整的虚拟列表。** 先做了三个原型量（都没有合并），流式是同一条约 3,800 字的回复流 14 秒的主线程总时间，切换是点击到下一帧，单位毫秒：

| 原型 | 做法 | 流式，500 轮，没翻过历史 | 流式，500 轮，翻过一遍 | 切换，200 轮 |
|---|---|---|---|---|
| 当时的 main | 全部挂载 | 2,707 / 2,792 | 3,369 / 3,388 | 892 |
| 懒挂载 | 只挂载视口上下各 1,200px 里的轮，其余留占位高度，挂上之后不卸 | 2,240 / 2,233 | 3,547 / 3,465 | 128 |
| 占位卸载 | 同上，离开范围的轮换回记着高度的占位 | 2,218 / 2,232 | 2,391 / 2,334 | 92 |
| 末尾一段 | 只挂载末尾 20 轮，没有占位 | 1,981 | 没量 | 172 |

- 没翻过历史是最常见的情况，末尾一段最省：另外两种里 500 个占位节点还在消息栈里，浏览器每帧照样要过一遍。
- 末尾一段没有占位高度。占位的高度要一直记对，滚动锚定、导航轨、提问条、批注定位都要认占位，这是另外两种复杂度的主要来源。
- 占位卸载在「翻过一遍历史」和切换上更好。这部分收益没有拿，登记成性能待办的 L3、C7，写了数据和两个方向。
- 真实应用里「挂载很多轮」只来自一次聊了很多轮、或往上翻过很多历史：Host 一页只给 20 轮，重开应用回到 20 轮。所以先解决「只增不减」，而不是做一个能放一万轮的列表。

**几个数是怎么定的。**

- 一次挂回 5 轮：挂回在滚动事件里同步做，一次 20 轮量到 70–92 毫秒，10 轮 34–44，5 轮 20–24。连续往上翻时，5 轮没有超过 33 毫秒的帧。
- 提前一屏：提前量比滚轮一格、Page Up 一页小的话，这一下先撞到已挂载内容的顶，下一次滚动才接上。
- 离开底部才挂：挂回来的轮先按占位高度排，滚近了才修正成实际高度，要靠浏览器的滚动锚定把位置补上，跟着底部时锚定是关的。这个条件还保证刚收回的轮不会被下一个滚动事件又挂回来。
- 用户自己滚回底部不收回：收回会卸掉上面的轮，用户可能只是路过底部。代价是挂回来的轮要等下一次收回才卸（L3）。

**滚动锚定为什么一起修。** 做「往上翻时位置一格不差」的回归时发现 main 上就不成立：视口上沿正好切过一张提问卡片时，上面的轮修正高度，内容被整体推走（300px 一格往上翻，第 6 格内容走了 377px，多出 77px）。原因是 `rise-in` 播完后行上留着一个 `transform`，行里又有可滚动的区域，Chrome 拿它里面的内容当锚点时不补。挂回来的轮随后都要修正高度，不修的话这个功能会把它放大。

修法选的是让这些行退出锚点候选（`overflow-anchor: none`），不动动画。把 fill mode 改成 `backwards` 也能修，但这些行会在动画播完后离开合成层（40 轮的 mock 会话打开后，合成层从 22 个变成 17 个），有次像素抗锯齿的平台上文字的抗锯齿方式跟着变，那是性能待办 C6 里留给用户定的事。改关键帧的终点（写 `transform: none` 或不写）试过，没有用，计算值还是单位矩阵。

**没有单独落 execution plan。** 一轮里做完，规则都写进了设计文档（轮尾与导航规范「只挂载末尾一段」），没有要跨会话接力的步骤。

### 验证

测量都在渲染端生产构建加浏览器 mock 上，headless Chrome 157，4 核的云端 Linux 机器，改前（main `41a68347`）改后交替各量 2 遍。没有在 Electron 里量，只看量级。

**切换**（两个合成的长会话来回切，点击到下一帧，11 次的中位数，毫秒）：

| 轮数 | 改前 | 改后 |
|---|---|---|
| 20 | 120 / 120 | 120 / 120 |
| 50 | 248 / 232 | 128 / 120 |
| 100 | 432 / 424 | 136 / 136 |
| 200 | 840 / 848 | 160 / 160 |

**流式**（同一条回复流 14 秒，主线程总时间，毫秒）：

| 历史轮数 | 改前 | 改后 |
|---|---|---|
| 0 | 1,784 / 1,764 | 1,816 / 1,803 |
| 200，没翻过历史 | 2,203 / 2,202 | 1,975 / 1,934 |
| 500，没翻过历史 | 2,806 / 2,722 | 1,975 / 1,992 |
| 200，翻过一遍再回到底部 | 2,524 / 2,403 | 2,315 / 2,417 |
| 500，翻过一遍再回到底部 | 3,313 / 3,272 | 3,488 / 3,474 |

- 500 轮的会话流完之后：DOM 节点 74,270 → 5,001，堆 98.7 → 30.5 MB，事件监听 4,246 → 879。
- 「翻过一遍」之后两边都是全部挂载。500 轮高的那约 5% 查过：拿同一份代码、打开时就全部挂载的对照构建三方交替量，main 3,159–3,466、对照 3,108–3,238、改后 3,251–3,550，互相落在波动范围里。最长的一帧三边是同一帧（懒加载的样式表加载完后的一次全文档样式重算）。
- 代价：500 轮从底翻到顶，main 1.56 秒，改后 2.84–2.86 秒（挂载从打开挪到了这里），两边中间都没有超过 50 毫秒的帧。点导航轨最早的一轮：要挂 31 / 81 / 181 / 481 轮时是 128–137 / 273–282 / 558–579 / 1,351–1,367 毫秒（点击到下一帧），main 8–13 毫秒。

**位置**（真实浏览器，每一格核对内容位移等于滚轮距离）：

- 300 / 100 / 120 / 50px 的步长从底翻到顶，再加一组把视口调到 4,000px 高的 30 / 120px：改后没有一格出错。main 上 300px 的第 6 格走了 377px，100px 的第 11 格走了 178px，各多出约 77px；50px 的步长在这份数据上碰不到。
- 流式时跟着底部：200 轮的会话回放 20 遍，结束时都在底部，回到底部按钮没有出现。

**反向验证**：

- 去掉提问行的 `[overflow-anchor:none]`：`check:frontend-tokens` 报出这一行，`test:conversation-scroll` 失败在「a turn growing above moved the prompt card by 100px」。
- 只提交滚动锚定修复的那个状态（全部挂载）上，`test:conversation-scroll` 过 3 遍；同一份脚本放到没有修复的 main 上失败在同一句。
- 打开时挂载全部：守卫里组件级的 4 条失败。`turnIndexOf` 改成每次从头找：另外 3 条失败。

**界面**：浅色、深色、480px 窄窗各走一遍（打开 → 往上翻 → 点导航轨最早的一轮或滚到顶 → 回到底部），挂载的轮数是 20 → 20 → 40 → 20，没有页面报错。草稿批注指向第 1 轮、回到底部把它收回之后点「编辑」：先挂回 40 轮，评论框落在原文旁，内容还在。

**检查**：见 PR 说明（`pnpm test` 全量、`typecheck`、`lint`、前端各项检查、三个浏览器回归、`npm run ci`）。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 没有在 Electron 里跑，也没有接真实的 Host：往上翻到已挂载内容的顶之后接着向 Host 要上一页，这一段只有组件用例（假布局）覆盖。建议在桌面端开一个超过 40 轮的真实会话，从底一路翻到最早的一轮再点回到底部。
  - macOS、Windows 上没有看。滚动锚定的修复只在 Linux 的 Chrome 157 上验过。
  - 带工具调用、子智能体来信、长代码块的真实会话没有量，合成会话每轮是一问一答。
  - `Home` 键、拖滚动条到顶只做了代码上的推断（到已挂载内容的顶，之后每滚一下多 5 轮），没有单独的用例。
- **遗留**（都已登记）：
  - 性能待办 L3：挂回来的轮到下一次收回前一直挂着。L4：侧边对话、子 Agent 面板、Space 里的对话仍然全部挂载。C7：末尾 20 轮切换时还是一次全挂载。
  - 技术债表「切换会话后的滚动位置」：消息栈总高度正好相同的两个会话之间切换，视图停在中间。main 上就有，只在合成会话上见到，没有在这里修。
  - 技术债表「消息行留着入场动画的 transform」：C6 定下来要做的话，把 `[overflow-anchor:none]` 和检查规则一起删掉。
  - 一个没核实的观察：点完「滚动到底部」后鼠标停在按钮原来的位置，这时滚轮好像滚不动会话区。main 上也这样，没有查。
- **和截图比对（原来的 PR #238）对上的两处**。两边后来并进了同一个 PR（#240），在那里一起改了（`82b31af03`）：
  - 它的 `long-session`、`long-session-480` 两个场景原来等的是第 40 个 `section` 挂上，改成等第 20 个（`apps/desktop/scripts/browser-scenes.mjs`），不改会等到超时。
  - `long-session` 浅色、深色两张基线重出了。重出之前把两个分支合在一起跑过：布局坐标（到小数）和合成层都和基线一样，差在最后一轮提问卡片下面两个圆角的边框抗锯齿上，浅色 11 个像素、深色 20 个，颜色差 1–2 级。把挂载的轮数临时改成 29、30、40 都逐像素一致，20、31 不一致，所以和卡片在滚动层里的纵坐标有关，具体原因没有查到底。`long-session-480` 两张和其余 10 张逐像素一致，没有动。
  - 并在一起、再合并 main 之后：`test:visual` 14 张都和基线逐像素相同，`test:a11y` 没有比基线多的。
- **CI「桌面端浏览器回归」的用时跟着变了**。`test:conversation-scroll` 多查两段之后，Vite 的依赖缓存是冷的时它一步从约 15 秒变成约 26 秒；和另一个 PR 加的第四步合在一起，四步约 1 分钟（三遍是 62、63、59 秒）。`docs/CICD.md` 里那一句改成了这个数。

### 学习沉淀

- 新增 `docs/learnings/2026-12/retained-transform-breaks-scroll-anchoring.md`：入场动画播完留下的 transform，会让里面带滚动区域的行当不了滚动锚点；固定步长的滚动回归碰不到这种对齐，要把它直接摆出来。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/conversation/mounted-turns.ts`（新）
- `apps/desktop/src/renderer/components/conversation/use-mounted-turns.ts`（新）
- `apps/desktop/src/renderer/components/conversation/use-conversation-scroll.ts`
- `apps/desktop/src/renderer/components/conversation/turns.ts`
- `apps/desktop/src/renderer/components/conversation/TurnView.tsx`
- `apps/desktop/src/renderer/components/conversation/TurnNavigator.tsx`
- `apps/desktop/src/renderer/components/conversation/PinnedTurnPrompt.tsx`
- `apps/desktop/src/renderer/components/conversation/entry-animation.ts`
- `apps/desktop/src/renderer/components/ConversationView.tsx`
- `apps/desktop/src/renderer/components/composer/ResponseAnnotationPill.tsx`
- `apps/desktop/src/renderer/components/messages/response-annotation-context.ts`
- `apps/desktop/src/renderer/components/messages/useResponseAnnotationState.ts`
- `apps/desktop/src/renderer/components/messages/UserMessage.tsx`
- `apps/desktop/src/renderer/components/messages/CompactCommandBlock.tsx`
- `apps/desktop/src/renderer/components/messages/SubagentMessageCard.tsx`
- `apps/desktop/src/renderer/components/messages/BackgroundNoticeRow.tsx`
- `apps/desktop/src/renderer/styles/base.css`
- `apps/desktop/src/renderer/test/mounted-turns.test.ts`（新）
- `apps/desktop/src/renderer/test/use-mounted-turns.test.ts`（新）
- `apps/desktop/src/renderer/test/conversation-view-mounted-turns.test.tsx`（新）
- `apps/desktop/src/renderer/test/conversation-turns.test.ts`
- `apps/desktop/src/renderer/test/response-annotation-state.test.tsx`
- `apps/desktop/src/renderer/test/use-conversation-scroll.test.ts`
- `apps/desktop/src/renderer/test/fixtures/response-annotation-helpers.ts`
- `apps/desktop/scripts/test-conversation-scroll.mjs`
- `scripts/check-frontend-design-tokens.mjs`
- `scripts/test/frontend-design-tokens.test.mjs`
- `scripts/perf-guards.json`
- `docs/design-docs/frontend/front-轮尾与导航规范.md`
- `docs/design-docs/frontend/front-中间消息区规范.md`
- `docs/design-docs/frontend/front-composer-file-mentions-and-response-annotations.md`
- `docs/design-docs/frontend/front-新功能开发清单.md`
- `docs/design-docs/frontend/front-视觉token规范.md`
- `docs/coding-standards/perf-memory-conventions.md`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/exec-plans/perf-backlog.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/releases/feature-release-notes.md`
- `docs/learnings/2026-12/retained-transform-breaks-scroll-anchoring.md`（新）
- `docs/learnings/README.md`
