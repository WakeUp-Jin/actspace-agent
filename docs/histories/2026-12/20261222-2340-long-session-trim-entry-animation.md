## [2026-12-22 23:40] | Task: 长会话接着做：滚回最底下收回、切换第一帧少挂几轮、入场动画播完不留在元素上

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核、16 GB）`

### 📥 User Query

> 入场动画播完后从消息行上拿掉（C6）；长会话接着做：翻过历史之后也收回、切换时只挂载视口附近的轮（L3、C7）。

来自前端审计的后续项，对应性能待办的 L3、C7、C6。三项放在一个 PR 里，等用户在 macOS 或 Windows 真机上看过再合。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（`src/renderer/components/conversation/`、`components/messages/`、`styles/`、`scripts/test-conversation-scroll.mjs`、`scripts/visual-baseline/`）、`scripts/`（`check-frontend-design-tokens.mjs`、`perf-guards.json`）、`docs/`

**Key Actions:**

- **滚回最底下并停下时收回（L3 的一半）**（`conversation/use-conversation-scroll.ts`）：往上翻时挂回来的轮，原来要等来了新的一轮、点回到底部、发送消息或切换会话才收回。现在滚动停下来（`scrollend`）时人在最底下也收回到末尾 20 轮。监听是原生加在滚动容器上的（React 18.3 没有 `onScrollEnd`）。这几种情况这一次不收：离最底下还差一点；键盘焦点或选中的文字在要卸掉的轮里；有提问正在原地编辑；末尾 20 轮自己不够滚；末尾 20 轮还没补齐。
- **切换会话的第一帧少挂几轮（C7）**（`conversation/mounted-turns.ts`、`use-mounted-turns.ts`、`use-conversation-scroll.ts`）：打开会话的那一帧按会话区的高度估要挂几轮（`openingTurns`：高度 ÷ 170px 向上取整再加 1 轮，最多 20 轮），剩下的在主线程空闲时一批 5 轮补到 20 轮（`requestIdleCallback`，最多等 200 毫秒）。只在跟着底部时补；补上的轮不播入场动画。会话区的高度取量到过的最大值，应用启动后第一次打开会话时还没量过，照旧一次挂 20 轮。
- **入场动画播完不留在元素上（C6）**：消息行和后台通知展开的正文（6 个文件 7 处）、吸顶提问条、原地编辑器的 `rise-in` / `fade-in`，`styles/markdown.css` 里流式新块的淡入，fill mode 从 `both` 改成 `backwards`。带位移入场的五处原来为滚动锚定写的 `[overflow-anchor:none]` 删掉。
- **检查规则**（`scripts/check-frontend-design-tokens.mjs`）：`rise-in-without-overflow-anchor-none` 换成三条。`entry-animation-retained`：`animate-[rise-in_…]`、`animate-[fade-in_…]` 不许带 `both` / `forwards`。`message-row-animation-retained`：消息行上别的名字的 `animate-[…]` 也不许。`markdown-stream-fade-retained`：`markdown.css` 里流式块的那条规则不许。
- **测试**：
  - jsdom：四个相关的测试文件从 41 条变成 62 条（收回 8 条，切换第一帧 13 条）。组件测试的 `update()` 多等一步，等末尾一段补齐；已有用例的名字和断言没动。
  - 浏览器回归 `test:conversation-scroll` 多四段：滚轮滚回最底下后收回；选中的文字留住那些轮；切回长会话时第一次提交少于 20 轮、已经够滚、之后补齐、每一帧都贴着底；会话区和吸顶提问条上没有播完还在生效的动画。原有的「视口上沿切过提问卡片时卡片不动」一步还在。
  - 检查规则的脚本测试 39 条变 41 条：原来那一条换成三条，夹具多写一个 `styles/markdown.css`。
  - 截图基线换了 6 张，见「验证」。
- **守卫**（`scripts/perf-guards.json`）：`mounted-turns-bounded` 加一条用例（翻过很多再自己滚回最底下之后是 20 轮）；新增 `session-switch-opening-turns`、`entry-animation-not-retained`。切换第一帧那一项的用例是和代码一起写的，登记是后补的（隔了两个提交）。
- **文档**：`front-轮尾与导航规范.md`「只挂载末尾一段」；`front-中间消息区规范.md`「入场动画」；`perf-memory-conventions.md` §7；`front-新功能开发清单.md` §5；`front-视觉token规范.md` §13；`FRONTEND_VERIFICATION.md`；`perf-backlog.md`（C6、C7 和 L3 的一半移到已完成，新登记 C8）；`tech-debt-tracker.md`（三行）；发布记录；扩写一篇学习沉淀。

### 🧠 Design Intent (Why)

**收回为什么只在最底下、只在停下来时做。** 在最底下收，被卸掉的内容都在视口上面，跟随底部会把视图留在原处，不用按高度差补位置。在滚动事件里收不行：拖着滚动条时卸掉上面的内容，滚动条会在手底下变长。所以等 `scrollend`。离最底下还差一点时不收：收回后跟随会把视图拉到底，等于替用户滚了一下。这是性能待办里 L3 两个方向中第一个的简化版；还在往上看的时候不收，那一半留在待办。

**切换第一帧为什么不用占位高度。** 原来设想的是「只挂视口附近的轮，其余留占位」。占位的高度要一直记对，滚动锚定、导航轨、提问条、批注定位都要认它。现在没挂载的轮不占位置，靠跟随底部把视图留在最底下：补上来的高度在画出来之前就滚回去了，每一帧都贴着底。工作量没有少（1.5 秒里主线程的总时间一样），只是挪出了第一帧。

**入场动画为什么比原来登记的多做两处。**

- 吸顶提问条、原地编辑器是同样的写法，同样一直占着一层。
- 流式新块的淡入：只改消息行的话，正在写的回复在流式期间每个块各占一层，字是灰度的；流式结束、`data-streaming` 拿掉的那一下整条回复一起换成次像素。等于把「字换一下」挪到了最显眼的时候。改了之后每个块出现约 0.42 秒后各自换，结束时不再变。

**`[overflow-anchor:none]` 为什么一起删。** 它是给留下的 `transform` 打的补丁。不留 `transform` 之后用不着它，留着反而让这些行永远当不了滚动锚点。回归里「卡片不动」的那一步继续守着这件事。

**没有单独落 execution plan。** 三项都是性能待办里写明了方向的条目，一轮里做完；规则写进了规范，没有要跨会话接力的步骤。

### 验证

测量都在渲染端生产构建加浏览器 mock 上，headless Chrome 157，4 核的云端 Linux 机器，没有显卡（合成和光栅都是软件做的），改前改后交替量。没有在 Electron 里量，只看量级。

**收回**（先从底翻到顶、再滚回底部，然后流同一条约 3,800 字的回复 14 秒，主线程总时间，毫秒，各 2 遍）：

| 历史轮数 | 改前 | 改后 |
|---|---|---|
| 200 | 2,392–2,435 | 2,080–2,098 |
| 500 | 3,448–3,608 | 2,087–2,097 |

- 没翻过历史时不变：0 / 200 / 500 轮 1,817–1,828 / 1,934–1,970 / 1,977–1,997 → 1,797–1,826 / 1,957–1,969 / 1,975–1,976。
- 收回那一下的主线程时间和挂着的轮数成正比：60 / 200 / 500 轮是 24 / 53 / 129 毫秒，500 轮时有一个 97 毫秒的长任务。

**切换**（两个合成的长会话来回切，1440×900，每遍切回 11 次取中位数，各 2 遍，毫秒）：

| 轮数 | 点击到下一帧，改前 | 改后 | 最长的长任务，改前 | 改后 |
|---|---|---|---|---|
| 20 | 120–128 | 64–72 | 98–102 | 0 |
| 50 | 128–136 | 72 | 102–106 | 51 |
| 100 | 136–144 | 80–88 | 112–114 | 57–63 |
| 200 | 160–168 | 96–104 | 131–141 | 77–81 |

- 1.5 秒里主线程的总时间没变（164–211 对 158–203 毫秒）。
- 50 轮的会话逐帧看（各 3 遍）：改前第一帧在点击后 148–165 毫秒、20 轮；改后第一帧在 77–116 毫秒、6 轮，之后 11、16 轮，182–262 毫秒时挂齐 20 轮，每一帧离底都是 0。

**入场动画**：

| 看的是什么 | 改前 | 改后 |
|---|---|---|
| 打开挂着 20 轮的会话后的合成层 | 22 层，其中消息行 10 个 | 11 层，没有消息行 |
| 带 200 轮历史流式输出期间的合成层（中位 / 最多） | 34–35 / 51 | 14 / 22 |
| 流式 14 秒的主线程总时间（0 / 200 / 500 轮历史，各 2 遍，毫秒） | 1,781–1,791 / 1,919–1,924 / 1,964–1,970 | 1,787–1,814 / 1,896–1,926 / 1,917–1,970 |
| 同上，整个浏览器的 CPU 时间（200 轮历史，各 3 遍，毫秒） | 7,080–7,270 | 5,940–6,090 |
| 其中 GPU 进程 | 2,800–2,860 | 1,360–1,390 |
| 其中渲染进程 | 4,210–4,350 | 4,490–4,650 |
| `RasterTask` 个数 / 总时间（开 tracing，各 2 遍） | 14,337–14,367 个 / 751–776 毫秒 | 12,863–12,951 个 / 1,217–1,227 毫秒 |

- 主线程没有变。省下的是软件合成那一部分（GPU 进程里做合成的线程约少一半）；光栅反而多了（渲染进程的其它线程 1,545–1,609 → 1,922–2,125 毫秒）。光栅为什么变多没有查实，推测是文字改画进了共用的滚动内容层。有显卡的机器上这两部分走另一条路径，没有量。
- 文字（字形边上带颜色的像素 / 比背景明显深的像素，前一个数是 0 就是灰度抗锯齿）：打开时看得见的回复段落 0 / 756 → 797 / 800，提问卡片 0 / 3,003 → 3,234 / 3,282，正在写的回复 0 / 1,517 → 1,555 / 1,568，吸顶提问条 0 / 2,033 → 2,304 / 2,200，原地编辑器 0 / 1,948 → 2,189 / 2,102。
- 动画没有多播：打开会话后翻到顶再回到底部、流式输出中滚走再滚回来，改前改后入场动画开始的次数一样（消息行 `rise-in` 5 次、`fade-in` 4–5 次，流式块 36 次），没有一个元素重播。

**截图基线换了 6 张**（`test:visual` 的固定浏览器把字都画成灰度，字形没有变）：`long-session` 浅 / 深 1,334 / 3,080 个像素，`long-session-480` 浅 / 深 206 / 660 个，`turn-deliverables` 浅 / 深 1,334 / 3,079 个；颜色差 1 级，480 深色最多 2 级。除 17 个像素外都在吸顶提问条四周：它的渐变底和卡片阴影原来画在淡入占着的那一层里。那 17 个散在消息正文里，其中 15 个在 480 深色的代码块圆角和行内代码边缘。换完之后连跑两遍，14 张都和基线逐像素相同。

**反向验证**：

- 收回的每个条件逐个去掉，都有 jsdom 用例失败；浏览器回归的两段在改之前的代码上失败。
- `openingTurns` 改成总是返回 20：登记成守卫的两条用例都失败。
- 提问条或提问行改回 `both`：`check:frontend-tokens` 报出那一行，脚本测试里拿规则过真实源码的那一条失败，`test:conversation-scroll` 失败在「没有播完还在生效的动画」一步。提问行改回 `both`、再跳过这一步：失败在「卡片被推走 100px」。

**界面**：40 轮的 mock 会话走了一遍并录了下来（打开 → 滚轮翻到顶 → 滚轮滚回最底下 → 切到另一个会话再切回），挂载的轮数是 20 → 40 → 滚的过程中一直 40、停在最底下后 20 → 切回时第一次提交 5 轮，之后 10、15、20 轮；没有页面报错。

**检查**：见 PR 说明（`pnpm test` 全量、`typecheck`、`lint`、前端各项检查、四个浏览器回归、截图比对、`npm run ci`）。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 没有在 Electron 里跑，也没有接真实的 Host。带工具调用、子智能体来信、长代码块的真实会话没有量，合成会话每轮是一问一答。
  - 入场动画：Windows（ClearType）真机上淡入结束的那一下没有人看过。按 Linux 上量到的，消息行约 0.26 秒后、流式的每个块约 0.42 秒后、提问条和编辑器约 0.14 秒后，这一块的字从灰度换成次像素，会变锐一点。macOS 上 Chrome 应当不做次像素抗锯齿、看不出变化，这是推断。有显卡的机器上流式有没有变化没有量。建议在两个平台的真机上各看一次：打开会话、发一条消息、看一条带代码块的长回复流式输出。
  - 收回：触控板惯性滚动、macOS 的回弹没有量过。拖滚动条只在有界面的 Chrome 里试过（拖的过程中不发 `scrollend`，松手才发；流式时按着滚动条停在最底下不松手，跟随写入会触发一次收回，视图不动）。
- **遗留**（都已登记）：
  - 性能待办 L3：还在往上看的时候，挂回来的轮一直挂着。L4：侧边对话、子 Agent 面板、Space 里的对话仍然全部挂载。C8（新登记）：应用启动后第一次打开会话，末尾 20 轮还是一次挂上。
  - 技术债表「入场动画播完不留在元素上，真机没验」：上面三件没验证的事，和碍眼时怎么回退（只回退流式块那一处，或整项回退）。
  - 技术债表「切换会话后的滚动位置」：两个一样高的会话之间切换后视图停在中间，现在只在轮数不超过第一帧挂载数时出现（各 3、6 轮照旧，各 8、20、50 轮不再出现）。没有在这里修。
  - 技术债表「贴底跟随」：流式中途跟随偶尔停掉。量入场动画时又碰到，补了宽窗的数：1440×900、主线程降速 4 倍，各回放 11 遍，main 停 3 次，这个分支改入场动画之前 2 次、之后 2 次，分不出差别。原因在 `handleMessagesScroll` 的判断里，这个 PR 没有改它。（2026-12-23 补：已经由 #257 修了，见下面「合并 main 之后」。）
- **没有动的**：批注浮层的 `annotation-pop-in … both`、设置页的 `settings-saved-fade … forwards`、运行状态行的进出动画（`agent-activity.css`）、Space 的动画。它们不在消息行上，也不在新规则的范围里。
- **顺带看到、没有改的**：`check:frontend-tokens` 报的行号在文件里有块注释时会偏（先去掉注释再数行，`PinnedTurnPrompt.tsx` 第 9 行报成第 8 行）。原来就这样。

### 学习沉淀

- 扩写 `docs/learnings/2026-12/retained-transform-breaks-scroll-anchoring.md`：同一个根因（入场动画播完还留在元素上）的第二个后果，占着的合成层让文字换了抗锯齿方式；稳定的做法从「让这些行退出锚点候选」改成「fill mode 用 `backwards`，播完不留」，旧做法和它的局限留了一段说明。标题和索引跟着改了。

### 合并 main 之后（2026-12-23）

用户合并了 #256、#258、#259、#257（#243 的提交在 #257 的分支里，一起合并了）。这个分支和 `main`（`ad0b07d91`）有 4 个文件冲突，都是两边在同一个位置各加了内容，两边的都保留：

- `apps/desktop/scripts/test-conversation-scroll.mjs`：两边都在脚本末尾加了一段。#257 的一段（停在底部时最后一轮变矮 25px、下一帧内容变高，之后还跟着）放在前面：它要求进来时视图在最底下、回到底部的按钮不显示，和它在 main 上的位置一样。这个分支的三段（滚回最底下收回、选中的文字留住那些轮、切到别的会话再切回）放在后面，最后一段会换会话。
- `docs/FRONTEND_VERIFICATION.md`：这个脚本的说明。main 是查四件事，这个分支是七件，合成八件，顺序和脚本一致。
- `docs/design-docs/frontend/front-视觉token规范.md`：`check:frontend-tokens` 那一行。这个分支换掉的那条规则，和 main 新加的两条（悬停显隐要配键盘聚焦、`className` 上不直接写模板字符串），都在。
- `docs/exec-plans/tech-debt-tracker.md`：相邻的三行。「贴底跟随」用 main 的；「切换会话后的滚动位置」「入场动画播完不留在元素上，真机没验」用这个分支的。

跟着改了一句：`docs/learnings/2026-07/scroll-navigation-needs-one-scroll-source-of-truth.md`（#257 带进来的）说那一段在滚动回归脚本的「最后一段」，现在它后面还有三段，改成按注释的开头指。

**上面几处说法因此变了，原文没有改：**

- 「遗留」里的「贴底跟随」：这个问题由 #257 修了，这个分支合并 main 之后带上了修复。技术债表那一行现在是 main 的写法（已经修了，还覆盖不到一种顺序）；这里量的宽窗数据不再写在技术债表里，只留在这份 history。「Changes Overview」里说技术债表改了三行，相对 main 现在是两行。
- 数字：浏览器回归 `test:conversation-scroll` 查八件事（main 四件，这个分支多四件）；四个相关的 jsdom 测试文件 65 条（#257 给 `use-conversation-scroll.test.ts` 加了 3 条，main 上是 44 条）；检查规则的脚本测试 46 条（main 44 条）；性能守卫 48 项（main 46 项）。

**两边都改了 `use-conversation-scroll.ts` 的逻辑，git 自动合并了，没有冲突。** #257 让跟随逻辑把自己确认过的底部位置记下来，滚动事件拿它来比；这个分支加了滚回最底下时收回、第一帧之后分批补齐。收回和补齐都是经过这个 hook 的提交，提交之后跟随逻辑会把新的位置记下来，所以两边叠在一起没有再改代码。除了读代码，另外做了两组回放（渲染端生产构建加浏览器 mock，headless Chrome，合并前的分支头 `d593b977d` 和合并之后交替放）：

- #257 修的那个问题（`?mock=markdown`，20 轮历史，主线程降速 4 倍）：1440×900 各 12 遍，合并前停 5 次，合并之后没有停（其中 6 遍出现了同一个滚动事件，都接着跟到了底）；480×800 各 4 遍，合并前停 2 次，合并之后没有停。
- 这个分支特有的一种顺序：回复流式输出中往上翻到挂回一批（20 → 25 轮），再用滚轮滚回最底下，收回发生在流式中途（60 轮历史；降速 4 倍 4 遍，不降速 2 遍）。合并前后各 6 遍，都在流式中途收回到 20 轮，之后一直跟到回复结束。这 12 遍里没有出现上面那个滚动事件，所以「收回之后紧跟着某一块变矮」这种顺序没有放到。

合并后重新跑了全量 `pnpm test`、`npm run ci`、`pnpm lint`、两端类型检查、前端各项检查、四个浏览器回归（滚动回归连跑三遍）、`test:visual`（14 张都和基线逐像素相同）和 `test:a11y`，结果见 PR 说明。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/ConversationView.tsx`
- `apps/desktop/src/renderer/components/conversation/use-conversation-scroll.ts`
- `apps/desktop/src/renderer/components/conversation/mounted-turns.ts`
- `apps/desktop/src/renderer/components/conversation/use-mounted-turns.ts`
- `apps/desktop/src/renderer/components/conversation/PinnedTurnPrompt.tsx`
- `apps/desktop/src/renderer/components/conversation/TurnPromptEditor.tsx`
- `apps/desktop/src/renderer/components/messages/UserMessage.tsx`
- `apps/desktop/src/renderer/components/messages/AssistantReply.tsx`
- `apps/desktop/src/renderer/components/messages/ThinkingBlock.tsx`
- `apps/desktop/src/renderer/components/messages/CompactCommandBlock.tsx`
- `apps/desktop/src/renderer/components/messages/SubagentMessageCard.tsx`
- `apps/desktop/src/renderer/components/messages/BackgroundNoticeRow.tsx`
- `apps/desktop/src/renderer/styles/base.css`
- `apps/desktop/src/renderer/styles/markdown.css`
- `apps/desktop/src/renderer/test/conversation-view-mounted-turns.test.tsx`
- `apps/desktop/src/renderer/test/mounted-turns.test.ts`
- `apps/desktop/src/renderer/test/use-mounted-turns.test.ts`
- `apps/desktop/src/renderer/test/use-conversation-scroll.test.ts`
- `apps/desktop/scripts/test-conversation-scroll.mjs`
- `apps/desktop/scripts/visual-baseline/long-session-light.png`
- `apps/desktop/scripts/visual-baseline/long-session-dark.png`
- `apps/desktop/scripts/visual-baseline/long-session-480-light.png`
- `apps/desktop/scripts/visual-baseline/long-session-480-dark.png`
- `apps/desktop/scripts/visual-baseline/turn-deliverables-light.png`
- `apps/desktop/scripts/visual-baseline/turn-deliverables-dark.png`
- `scripts/check-frontend-design-tokens.mjs`
- `scripts/test/frontend-design-tokens.test.mjs`
- `scripts/perf-guards.json`
- `docs/design-docs/frontend/front-轮尾与导航规范.md`
- `docs/design-docs/frontend/front-中间消息区规范.md`
- `docs/design-docs/frontend/front-新功能开发清单.md`
- `docs/design-docs/frontend/front-视觉token规范.md`
- `docs/coding-standards/perf-memory-conventions.md`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/exec-plans/perf-backlog.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/releases/feature-release-notes.md`
- `docs/learnings/2026-12/retained-transform-breaks-scroll-anchoring.md`
- `docs/learnings/2026-07/scroll-navigation-needs-one-scroll-source-of-truth.md`（合并 main 时改了一句）
- `docs/learnings/README.md`
