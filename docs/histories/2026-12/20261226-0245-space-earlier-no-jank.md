## [2026-12-26 02:45] | Task: Space 往上滚接更早内容时的三处不完美：顶部上移 28 px、读页时卡顿、不满一屏的标签内容落到底部

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM，4 核）`

### 📥 User Query

> 现在行为是合理的，但是这个有 3 点不完美，你要解决啊。这个问题在普通会话之前有重新解决过的吧？

三点是上一篇（`20261226-0120-space-earlier-on-scroll.md`）里记的：停在最顶上等读取时内容上移 28 px、读完补回；读一页时有 50–120 毫秒的卡顿；内容不满一屏的标签，接上之后原来的内容落到屏幕底部。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（renderer）、`scripts`、`docs`

**Key Actions:**

- **已经挂着的回复不再重建**（`space-timeline.ts` 的 `stableMessages`）：已经出现过的块沿用第一次的 `renderKey`；新补进来的块撞了 key 就在后面加上事件 id。窗口开头没变（只是末尾追加）时不按 id 查，只比引用。
- **读回、挂上、补位置在一个任务里做完**（`use-earlier-on-scroll.ts` 重写）：读回一页后用 `flushSync` 同步提交，接着同步挂上、同步补滚动位置，中间状态不画出来。读的过程中记着的位置一直留着，每次提交后都对一遍；在最顶上补不下去的部分欠着。
- **不满一屏时自己往前补**（同一个 hook）：挂上的内容没有滚动条时，先挂已经读到的，还不够再读更早的页，一个标签最多自己读 12 页；出现滚动条后不再量。
- **按字数少挂**（`space-timeline.ts` 的 `MOUNT_CHARS = 2000`）：一次挂上的汇报文字满 2000 字就不再往前多挂一轮，至少挂一轮。打开标签和往上滚都用。
- **守卫**：`space-tab-mounts-tail` 换掉一条、加三条（够一屏不读；不满一屏时最多补 12 页；按字数少挂）；新增 `space-earlier-page-keeps-mounted`（补一页不重建挂着的回复）。每条都在拿掉对应实现后失败过。

### 🧠 Design Intent (Why)

**卡顿的根因不是「并入 100 条事件」，是回复被卸掉重挂。** 文字块的 `renderKey` 是 `turn:<轮>:<类型>:<序号>`，序号从已读窗口的开头数起（`packages/util/shared/src/session-selectors.ts` 的 `nextRenderKey`）。最前面半截的一轮往前补一页后，这一轮里每个文字块的序号都往后挪，key 全变，React 把它们卸掉重挂，Markdown 重新解析一遍。一轮工具调用多的要连读 6 页才露出新内容，挂着的长回复就被重建 6 次，每次 60–75 毫秒。主会话区很少碰到：它的一页按轮切，不会把一轮切成两半。改 key 的生成规则会动到所有用投影的地方，所以只在 Space 的 `stableMessages` 里让 key 粘住。

**上移 28 px 是中间状态被画出来了。** 读回的一页把最上面的时间分隔行带走（−28 px），而新内容要等下一次渲染才挂上；两次提交之间浏览器画了一帧，人在最顶上时又没法用滚动位置补。主会话区的做法（`use-conversation-scroll.ts`）是在滚动事件里用 `flushSync` 同步提交，这里照做：并入、挂上、补位置都在一个任务里。

**不满一屏为什么改成自己补。** 上一篇为了不让只有几封信的标签连读几十页，规定打开标签不读。代价是内容比一屏短时，第一次往上滚接上的内容只能把原来的内容推到屏幕底部（没有滚动条，位置留不住）。主会话区的规则是「挂载的轮填不满视口就继续往上补」。这里照做，但给读页加了上限：一个标签打开后最多自己读 12 页，读不满也停。

**为什么按字数而不是按高度。** 高度要挂上之后才知道；解析耗时跟字数走，字数挂之前就有。2000 字大约是一段长汇报，这时只挂这一轮；普通长度的对话照旧挂 3 轮。

### 实测

真实的 Electron 窗口（开发构建，Linux 4 核），两个成员各攒了 8 轮重的对话（每轮 60 步工具调用加一段 2500 字、40 小节、约 7000 px 高的回复）。鼠标滚轮每次往上 300 px，每次之后量最后一块在屏幕上的位置。

| 场景 | 之前 | 现在 |
|---|---|---|
| 要向服务读（重新加载后，两个成员各 80 次滚轮、读 3 次） | 在最顶上读时内容上移 28 px 再补回；每次读约 6 个长任务（53–126 毫秒） | 没有跳动；每次读 1 个长任务（63–89 毫秒），是新露出的那段回复第一次解析 |
| 不满一屏的标签（打开时只有一封信和一句回复） | 滚一下才读，读回后原来的内容落到屏幕底部 | 打开时已经补满、停在最底下，往上滚没有跳动 |
| 已经读到、只是没挂的内容 | 一次挂 5 轮，一个 227 毫秒的长任务 | 这种长回复一次挂一轮，每轮一个 54–79 毫秒的任务；没有跳动 |
| 协调 Agent 的标签（回复都短） | — | 没有跳动，没有超过 50 毫秒的任务 |
| 切标签（两个成员来回 16 次） | 点击到下一帧 230–238 毫秒，主线程约 290 毫秒 | 92 毫秒，主线程 142 毫秒（打开时只挂一段长回复） |

CDP 的帧记录：连续露出 4 段这种回复，436 帧里掉了 4 帧。

### Unverified & Leftovers（未验证与遗留）

- **遗留**：很长的回复第一次显示要 54–89 毫秒（开发构建），大约掉一帧。这是 Markdown 解析本身的耗时，所有对话共用一条管线（`components/messages/markdown/processor.ts`），按内容缓存渲染结果在 `docs/exec-plans/perf-backlog.md` 的 C1 里等拍板，这次没动。普通长度的回复不产生长任务。
- **未验证**：macOS 触控板（惯性滚动、顶部回弹时的触发和补位置），只能在 Mac 上看。
- **未验证**：读失败后的「重试」只有组件测试。
- **未验证**：生产构建下的数。上面都是开发构建量的。
- 侧边对话的「加载更早的消息」按钮保留，用户确认不改。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/session/{space-timeline.ts,use-earlier-on-scroll.ts}`
- `apps/desktop/src/renderer/test/{space-earlier-on-scroll,space-session-tail}.test.tsx`、`space-session-timeline.test.ts`
- `scripts/perf-guards.json`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`、`docs/exec-plans/{perf-backlog.md,tech-debt-tracker.md}`、`docs/releases/feature-release-notes.md`
