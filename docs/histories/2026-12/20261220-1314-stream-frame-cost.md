## [2026-12-20 13:14] | Task: 长会话下流式输出：轮次导航和提问条不再跟着消息更新整份重算

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 长会话下流式输出的每帧开销，三处局部修改

来自前端审计，是用户选中的后续之一。审计给的三处是：轮次导航每次都整条重建、吸顶提问条每次都重挂监听并测量、同一帧里的滚动位置读取合并成一次。

### 🛠 Changes Overview

**Scope:** `apps/desktop/src/renderer`（`components/conversation/turns.ts`、`TurnNavigator.tsx`、`PinnedTurnPrompt.tsx`、`components/ConversationView.tsx`、测试）、`scripts/perf-guards.json`、文档。

**Key Actions:**

- **导航项按轮沿用同一个对象**（`turns.ts` 的 `createTurnNavigationItems`）：每一轮的导航项按它的用户消息对象记在 `WeakMap` 里，最终回复的那几块没换就交回上一次的对象。原来每次消息更新都给每一轮新建一个对象，并把每轮的最终回复整段拼接、做一次空白归一。
- **回复预览只取开头 2,000 个字符**：摘要卡最多显示三行，原来是把整段回复拼起来再归一。正在输出的那一轮在回复超过 2,000 个字符之后，预览不再变，导航项也就不再换。截断用共享包现成的 `sliceWholeChars`，不会把代理对切成两半。
- **导航条只重渲染正在输出的那一个刻度**：`ConversationView` 在每一项都没变时沿用上一次的数组；`useTurnNavigator` 的 `sync` 改成经 ref 读最新的列表，自己不再跟着列表换，滚动回调和刻度的 `onNavigate` 因此保持不变；`TurnNavigator` 包上 `memo`。原来这三处任何一处都会让每个刻度连同它的 Tooltip 重渲染。
- **吸顶提问条不再跟着消息更新重挂监听**（`PinnedTurnPrompt.tsx`）：`update` 经 ref 读最新的轮次；effect 只在轮次列表的首尾 id 或条数变化时重跑。原来每次消息更新都拆掉重挂滚动和 resize 监听，并安排一次 `getBoundingClientRect`。
- **测试**：`conversation-turns.test.ts` 加 5 条（预览截断、1,000 和 10,000 轮时只有最后一项是新对象、回复超过预览长度后沿用、最终回复的取法和 `splitTurnMessages` 逐种情况一致、回复或状态变了给新对象）；新文件 `turn-rail-render.test.tsx` 2 条（数导航条和刻度的渲染次数）；`pinned-turn-prompt.test.tsx` 加 2 条；`conversation-view-navigation.test.tsx` 加 1 条。
- **守卫登记**：`scripts/perf-guards.json` 新增 `stream-turn-chrome-bounded`，登记其中 5 条。
- **文档**：性能约定第 7 条加一条规则；轮尾与导航规范的「滚动状态边界」加一条；性能待办的「已完成」加一行，「待做」加一节两项（见下面的遗留）。

### 🧠 Design Intent (Why)

- **先量再改。** 录了流式期间的 trace，按入口函数分。每帧都跑的是 Markdown 尾巴的渲染，基本不随轮数变。随轮数涨的 JS 都在消息列表的刷新里（流式期间每秒 3～4 次）：500 轮时每次中位 18.7 毫秒，超过一帧的 16.7 毫秒；0 轮是 1.9 毫秒。多出来的时间花在把全部刻度和 Tooltip 重渲染一遍、每轮做一次拼接和正则、提问条重挂监听并强制一次布局上。
- **为什么按用户消息对象记。** 轮的 id 只由用户消息决定，流式期间历史消息的对象不换，用它做 `WeakMap` 的键不用另设上限，消息被回收时条目跟着走。
- **为什么 `sync` 读 ref。** 它是滚动事件里调的回调，要的是「调用时最新的列表」，不是「列表变了就换一个函数」。仓库的 lint 约定对这种情况写的就是渲染时把最新值写进 ref。
- **第三处没有做。** 流式时 JS 里读布局的有三处（`handleMessagesScroll` 读 `scrollTop`、贴底时读 `scrollHeight`、提问条读 `getBoundingClientRect`）。按帧数了一遍：500 轮的 trace 里 544 帧，布局 1 次的 474 帧、0 次 65 帧、2 次及以上只有 5 帧，多出来的那几次合计约 3 毫秒。这三处只是把这一帧本来就要做的那一次布局提前做了，合并没有收益。审计里这几个函数的自耗时高，是这一次布局被算到了它们头上。
- **入场动画没有在这里改。** 量的时候发现历史消息的入场动画一直留在动画时间线上（500 轮约 1,000 个），去掉之后 500 轮的主线程总时间再降约 11%。后来查到它们是用户消息挂载时读 `scrollHeight` 带出来的。这一处在「切换会话」那一项（#203）里做：去掉那次读取，再把没播过的入场动画关掉。登记在性能待办 L1。

### 验证

测法：渲染端生产构建加浏览器 mock，headless Chrome；同一条约 3,800 字的回复流约 14 秒，前面挂 0、200、500 轮合成的历史（每轮一问一答，500 轮约 7.4 万个 DOM 节点）。改前改后交替各量 3 次，取中位数。单位毫秒，是流式这 14 秒里的累计。

| 历史轮数 | | 脚本 | 布局 | 样式重算 | 主线程总时间 |
|---|---|---|---|---|---|
| 0 | 改前 | 572 | 275 | 200 | 1,810 |
| 0 | 改后 | 585 | 279 | 204 | 1,837 |
| 200 | 改前 | 1,130 | 390 | 380 | 3,086 |
| 200 | 改后 | 665 | 390 | 374 | 2,626 |
| 500 | 改前 | 2,132 | 628 | 669 | 5,512 |
| 500 | 改后 | 733 | 609 | 642 | 3,872 |

- 500 轮：脚本 −66%，主线程总时间 −30%；200 轮：−41%、−15%；0 轮在波动范围内（三次的脚本时间改前 563～578，改后 573～594）。
- 消息列表每刷新一次（trace，500 轮）：中位 18.7 → 3.9 毫秒，最大 32.4 → 14.1 毫秒。
- 500 轮时超过 50 毫秒的长任务：改前 5 次测量每次 1～2 个（50～58 毫秒），改后 5 次测量里 3 次没有、2 次各有 1 个（50、51 毫秒）。
- 功能冒烟：改前改后的构建各跑一遍同一个脚本（30 轮历史加流式）：刻度数、贴底时的当前刻度、上滚后的提问条和当前刻度、回复继续增长时不被拉回底部、点刻度跳转、流式结束后的摘要卡。结果逐项相同，摘要卡截图相同；唯一的差别是摘要卡里的文字从整段回复变成开头 2,000 个字符，显示出来都是三行。
- 变异验证：把 11 处分别改回去（不走缓存、不截断、`sync` 重新依赖列表、去掉 `memo`、数组不沿用、`update` 重新依赖 `turns`、effect 不看列表结构、两个 ref 不更新、截断切开代理对、最终回复多算一块），每一处都有对应的用例失败。
- `pnpm --filter @actspace/desktop typecheck`、`pnpm lint`、`pnpm check:perf-guards`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`pnpm check:docs` 通过；全量 `pnpm test` 见 PR。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 没有在 Electron 里量，也没有用真实模型。数字来自浏览器 mock 的回放，消息列表每秒刷新 3～4 次；真实模型的片段更密时，刷新更频繁，改前的开销会更大。
  - 200、500 轮是合成的会话，每轮一问一答，没有工具调用、图片和长代码块。
  - 右侧边聊（`SideChatView`）也用提问条。读代码确认了它的滚动容器和提问条始终一起挂载，但没有在浏览器里单独验过，也没有单独量。
- **遗留**（都登记在 `docs/exec-plans/perf-backlog.md` 的「长会话下的流式输出」）：
  - L1 历史消息的入场动画，在「切换会话」那一项（#203）里解决。
  - L2 已挂载的轮数本身带来的浏览器每帧开销（布局、样式、可见性计算、绘制），待查。改后 500 轮的主线程总时间仍是 0 轮的 2.1 倍，剩下的都在这里。
  - 发布记录没有在这个 PR 里改，和同一批的其他 PR 一起补。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/conversation/turns.ts`
- `apps/desktop/src/renderer/components/conversation/TurnNavigator.tsx`
- `apps/desktop/src/renderer/components/conversation/PinnedTurnPrompt.tsx`
- `apps/desktop/src/renderer/components/ConversationView.tsx`
- `apps/desktop/src/renderer/test/conversation-turns.test.ts`
- `apps/desktop/src/renderer/test/turn-rail-render.test.tsx`
- `apps/desktop/src/renderer/test/pinned-turn-prompt.test.tsx`
- `apps/desktop/src/renderer/test/conversation-view-navigation.test.tsx`
- `scripts/perf-guards.json`
- `docs/coding-standards/perf-memory-conventions.md`
- `docs/design-docs/frontend/front-轮尾与导航规范.md`
- `docs/exec-plans/perf-backlog.md`
- `docs/histories/2026-12/20261220-1314-stream-frame-cost.md`
