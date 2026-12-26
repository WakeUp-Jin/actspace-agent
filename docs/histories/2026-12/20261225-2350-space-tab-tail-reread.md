## [2026-12-25 23:50] | Task: Space 切标签只挂末尾、重读不重渲染，并在真实窗口里验收「后台命令很重时界面保持流畅」

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM，4 核）`

### 📥 User Query

> 「切成员标签时会整份重读一次会话」这一项可以做。没验的那几项你能不能自己验，在 Linux 上验也可以。

### 🛠 Changes Overview

**Scope:** `packages/client/client`、`apps/desktop`（renderer）、`scripts`、`docs`

**Key Actions:**

- **重读不换对象**（`@actspace/client` 的 `applyEnvelope`）：读回的页没有比 cell 新、合并后的内容又和 cell 里的一样时，沿用 cell 里的快照、事件窗口、投影值、延迟详情这几个对象；cell 没有字段变化就不通知订阅者。比较是逐字段比内容，服务没推进修订号就改了的字段照常替换。
- **重新挂载沿用上次的投影**（`renderer/session/session-store.ts`）：`useChatSessionRecord` 按事件窗口对象记着最近一次投影出的记录。切回标签时组件是新的，窗口对象没变就直接用，不把整个窗口再投影一遍。
- **Space 标签只挂末尾**（`space/session/use-timeline-tail.ts`、`space-timeline.ts`、`SpaceSessionView.tsx`）：切到一个标签时挂倒数 3 轮和它们之间、之后的块，末尾没有轮次时最多 40 项。「加载更早的」先挂已经读到的，一次 5 轮（最多 20 项），挂完了才读上一页。从动态、看板定位到没挂载的块时先挂再滚。
- **「加载更早的」两个老问题**（同一个按钮，顺手修）：
  - 一页按事件条数切（100 条）。一轮有 60 步工具调用时要读 6 页才读完，中间几页只给折叠着的步骤添行，点了界面没变化。现在点一次接着读，读到时间线多出一项、或最上面半截的那一轮补到了开头为止，最多 12 页。
  - 读回的一页会让最上面那一轮换 key 重挂。重挂的一轮先按 240px 的占位高度排版，内容一时不够一屏，贴底逻辑把它当成「已经在底部」，等内容撑开就滚到了最底下。现在读的这段时间不恢复贴底。
- **守卫**：登记 `session-reread-keeps-references`、`space-tab-mounts-tail`，登记的守卫测试在旧代码上都失败过。

### 🧠 Design Intent (Why)

**为什么把「只挂末尾」也做了。** 上一份 history 说 Space 成员会话「实际攒不到很多轮」，这是错的。事件窗口只在重新打开应用时才缩回最后一页，应用开着的时候实时事件一直往窗口里加。在真实窗口里量：两个成员各攒了 9 轮（每轮 60 步工具调用加一段 40 小节的回复），切一次标签点击到下一帧 571 毫秒，时间几乎都花在把这 9 轮挂上去。只让重读不重渲染，这个数动不了多少。只挂末尾原本就在批准的方案里，所以一起做了。

**为什么切标签时还在读。** 没订阅的会话收不到实时事件，切回来必须读一次才能补上。在桥里按「cell 已经是最新」跳过这次读，要给同步路径加一套新鲜度判断，判错了就是界面显示旧内容。读是异步的，读回来已经不触发渲染，跳过它只省几毫秒，不值得冒这个险。

**为什么只挂 3 轮、一次多挂 5 轮。** 挂载的开销按轮算，一轮可以很重。测试里一轮约 57 毫秒，一次挂 12 轮的那一下是 624 毫秒，改成 5 轮后是 200–376 毫秒。平常的轮比这轻得多。

**没有做挂载后在空闲时补挂。** 主会话区那样做是为了往上滚不用点按钮。Space 的标签已经有「加载更早的」，补挂会让滚动条在切过来之后自己变长。

### 实测

真实的 Electron 窗口（开发构建，Linux 4 核），接一个本机的假模型服务，成员真的通过 Host 跑 Bash。

| 场景 | 改前 | 改后 |
|---|---|---|
| 切标签，两个成员各攒 9 轮重的对话，点击到下一帧 | 571 毫秒（主线程 665） | 233 毫秒（主线程 298） |
| 切标签，只攒 3 轮 | — | 234 毫秒，和攒 8 轮一样 |
| 切标签，刚重新加载、只有最后一页，主线程 | 171 毫秒 | 136–145 毫秒 |

剩下的 233 毫秒里约 130 毫秒是挂上的 3 轮回复重新解析 Markdown（性能任务表 C1，待拍板）。

界面跟手程度（打字 75 个字符、滚轮上下各 60 格、切标签 8 次，记帧间隔和交互耗时）：

| 负载 | 打字最慢一次 | 超过 50 毫秒的帧 | 切标签最慢一次 |
|---|---|---|---|
| 空闲 | 16 毫秒 | 0 | 72 毫秒 |
| 成员的命令占满 4 个核（优先级低一档，第二个成员在排队） | 40 毫秒 | 0 | 72 毫秒 |
| 同样的 8 个进程不降优先级、不排队（在应用外面直接起，等于改动之前） | 48 毫秒 | 11 | 144 毫秒 |

其余几项：

- 成员的命令进程 `nice` 值是 10。
- 成员甲在跑占 3 个核的命令时，成员乙同一条命令的结果末尾是 `Waited 18s before starting: other heavy commands were using the machine.`，进程确实等甲结束才起。
- 22 步的一轮跑到第 18 步时显示「更早的 8 步」，点开是全部步骤。
- 成员起了一个后台命令后，走 `spaces.stopMember`（协调 Agent 停成员、远端成员的停止按钮用的那一条）进程结束，成员的对话里出现「后台任务 · 已停止」；从菜单归档 Space，另一个成员的后台命令也结束。
- 「复制快照」末尾两段有数：服务请求 97 次、超过 200 毫秒的 5 次；界面长任务 4 次。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：macOS 真机。Linux 的调度对交互进程本来就比较照顾，macOS 上降一档优先级够不够要实测；`vm_stat` 和 macOS `ps` 的口径也没核对。要验的项在技术债表「没有实机验证记录的功能」。
- **未验证**：从动态、看板定位到一块没挂载的内容，只有单元测试。验证用的 Space 里成员是直接对话的，没有派活记录可点。
- **未验证**：本机成员标签里的停止按钮走的是普通的中止，不经过 `spaces.stopMember`，不会停后台命令。这是原有行为，这次没动。
- **遗留**：侧边对话、子 Agent 面板仍然全部挂载（性能任务表 L4）。
- **遗留**：挂上的回复每次重新解析 Markdown（C1）；读更早的一页时整个窗口重新投影（P7）。数字已补进性能任务表。

### 📁 Files Modified

- `packages/client/client/src/sessions/session.ts`、`src/test/session-store-reread.test.ts`
- `apps/desktop/src/renderer/session/session-store.ts`
- `apps/desktop/src/renderer/components/space/session/{SpaceSessionView.tsx,space-timeline.ts,use-timeline-tail.ts}`
- `apps/desktop/src/renderer/test/{session-reopen-render,space-session-tail,space-timeline-tail}.test.tsx`、`space-session-timeline.test.ts`
- `scripts/perf-guards.json`
- `docs/design-docs/frontend/front-会话状态与数据流规范.md`、`docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/exec-plans/{perf-backlog.md,tech-debt-tracker.md}`、`docs/releases/feature-release-notes.md`
