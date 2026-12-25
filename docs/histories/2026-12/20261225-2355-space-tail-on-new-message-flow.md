## [2026-12-25 23:55] | Task: 合并 main 的 Space 消息流重做，把「只挂末尾」和「运行中步骤限量」接到新的流上

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM，4 核）`

### 📥 User Query

> （同一个 PR 的后续）main 合进了 Space 消息流重做，这个分支和它冲突。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（renderer）、`scripts`、`docs`

**Key Actions:**

- **合并 `origin/main`**。main 把 Space 的对话从 `buildTimeline` + `TurnView` 换成了 `buildStream` + `StreamItems`（一轮拆成提问、过程、汇报、尾部几块，和 Space 事件按时间穿插）。这个分支接在旧结构上的三处改动按新的流重接，下面三条。
- **只挂末尾**（`space-timeline.ts`、`use-timeline-tail.ts`、`SpaceSessionView.tsx`）：`tailStart`、`earlierStart` 改成在 `ViewItem[]` 上数轮次和块数。流在 `SpaceSessionBody` 里算出来，切出末尾一段再交给 `StreamItems`。打开时挂倒数 3 轮（最多 40 块），点一次多挂 5 轮（最多 40 块）。
- **「加载更早的」连读**：判断「这一页有没有让界面多出东西」改成看流的块数。第一块换了 key 时（最上面半截的一轮补到开头、步骤从一步变成一行摘要），末尾照原来的块数挂，不回到只挂 3 轮。
- **成员还在跑的一轮步骤限量**（`space-timeline.ts` 的 `foldRunning`、`SpaceStream.tsx`）：新的流里「均衡」档成员运行中的步骤是逐块平铺的，不再经过 `ToolActivityGroup` 的运行态，原来那条限量对 Space 失效。加一种 `earlier` 块，把更早的、已经有结果的步骤收成「更早的 N 步」，点开才挂上。行数规则 `foldedRowCount` 挪到 `conversation/turns.ts`，普通会话和 Space 共用。
- **定位**：`locateEvent` 找到目标后，先把它所在的顶层块挂上（`topLevelKey`），再展开、再滚。
- **守卫**：`running-process-rows-bounded` 补上 Space 的两个测试，`space-tab-mounts-tail` 补上按块数轮次的测试。把实现拿掉后这些测试都失败过。

### 🧠 Design Intent (Why)

**为什么不把流的计算留在 `SessionStream` 里。** 「加载更早的」按钮在流的外面，要知道前面还有没有没挂的块；连读要知道流有没有变长。两处都要拿到整条流，所以提到 `SpaceSessionBody`。`SessionStream` 只剩下取打开文件的那几个回调。

**为什么 `earlier` 只在成员的「均衡」档。** 协调标签的「均衡」档本来就把连续几步收成一行；「详细」档是用户要求全部平铺。只有成员「均衡」档在运行中是平铺的，而成员正是一轮几十上百步的那一类。

**第一块换 key 时为什么照块数挂。** 旧结构里一轮是一块，key 换了就是这一轮没了。新的流里一轮是很多块，读一页、一轮结束都会让某一块换 key，这时回到「只挂 3 轮」会把用户刚点开的内容收回去。

### 实测

合并后的代码，真实的 Electron 窗口（开发构建，Linux 4 核），和上一份 history 同一套场景。

| 场景 | 合并前（这个分支） | 合并后 |
|---|---|---|
| 切标签，两个成员各攒 8 轮重的对话，点击到下一帧 | 平均 233 毫秒 | 32 次切换，平均 230–238 毫秒，中位数 216 毫秒（主线程平均 288–303） |
| 切标签，攒 3 轮 | 234 毫秒 | 约 200 毫秒（6 次，只算攒满 3 轮的那个成员；另一个成员第 1 轮没发出去，只有 2 轮重的，145 毫秒左右，不算） |

合并前后在同一个量级，差别在测量的抖动以内（同一份状态下单次 192–336 毫秒）。一次切换里约 140–150 毫秒仍然是挂上的 3 轮回复重新解析 Markdown（C1）。搭流本身很轻：攒 8 轮（约 500 块）时，`buildTurnEntries` 1.3 毫秒，`buildStream` 0.3 毫秒；重读时逐字段比较整个窗口 4–9 毫秒。

- 成员标签打开后只有最后一页时，点 4 次「加载更早的」，每次界面都多出内容，视图留在原处。
- 22 步的一轮跑到第 17 步时显示「更早的 7 步」，下面平铺 10 步；点开是全部步骤。
- 从动态定位到没挂载的块：协调 Agent 给成员发一封信，之后再说 6 轮话，切走再切回来只挂着最后 3 轮、看不到那封信；在「动态」里点这封信，信那一行和它后面的内容挂上，信在视口里。另有组件测试（`space-session-flow.test.tsx`「目标在没挂载的那一段」）。上一份 history 里这一项记的是「未验证」。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：macOS 真机（同上一份 history）。
- **遗留**：`buildStream` 在流式输出的每一帧都把所有已加载的块过一遍（main 上就是这样，这次没动）。现在很轻（约 500 块 0.3 毫秒），但它随标签里攒下的内容线性增长，登记在性能任务表 L6。
- **遗留**：重读时逐字段比较整个事件窗口（这个分支加的，`sameContent`），攒 8 轮时 4–9 毫秒，同样随窗口增长，记在 L6 同一行。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/session/{SpaceSessionView.tsx,SpaceStream.tsx,SpaceDock.tsx,space-timeline.ts,use-timeline-tail.ts}`
- `apps/desktop/src/renderer/components/messages/ToolActivityGroup.tsx`、`components/conversation/turns.ts`
- `apps/desktop/src/renderer/test/{space-session-flow,space-session-tail,space-timeline-tail}.test.tsx`、`space-session-timeline.test.ts`
- `scripts/perf-guards.json`
- `docs/design-docs/多智能体协作/{front-space-V1-界面规范.md,front-space-消息流收敛.md}`、`docs/design-docs/frontend/front-中间消息区规范.md`
- `docs/exec-plans/perf-backlog.md`
