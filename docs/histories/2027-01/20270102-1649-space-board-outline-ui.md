## [2027-01-02 16:49] | Task: Space 看板改成大纲

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（macOS VM，Apple silicon）`

### 📥 User Query

> 任务树第一步合并后：这个前端界面我们没有讨论过，现在设计得很一般。问题是：还是一张列表、大任务和小任务分不出来、看不到整体、不能按成员看、图标和间距粗。任务字段不动，只谈界面，先出三版方向看看。
>
> （看过钻取、大纲、宽视图三版 demo 后）选 B 大纲。共用的部分要四样：「任务 / 成员」切换、顶上的状态分布条（图例能点当筛选）、状态图标重画（做完回到灰色）、通知收成底部一行。搜索不要。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（渲染层 Space 右栏）、`docs`

**Key Actions:**

- **大纲**：第一层的分组画成小节，标题滚动时吸在顶上，带做完数、卡住数和通栏的分布条；往下的分组一行一个，右边一小段分布条。层级用左边的竖线表示，不再一层层缩进。小节和分组行不放状态图标。任务行标题不加粗，卡住的把原因写在第二行。
- **整块看板的进度**：顶上「全部任务 做完/总数」、分布条和图例。图例能点，只看那一种状态，替掉原来的「N 件卡住」；行模型里 `blockedOnly` 换成 `status`。只看一种状态时，那种任务不超过 100 条才把分组全部展开。
- **按成员看**：新的纯函数 `board-member-rows.ts`，同一棵树按负责人分组：待派一组在最上面，成员按卡住、在做的多少排，手上没活的收成一行头像。只收叶子，上级取消了的不收，各组加起来等于顶上的总数。
- **状态图标**：重画成同一个圆从空到满，和 lucide 同样的画布和线宽。做完回到灰色，只有进行中和卡住带颜色。统计标签里的看板任务改用同一套颜色。
- **通知**：收成最底下一行（条数和最新一条），点开是全部，自己滚动，按 50 条一页挂载。
- **布局**：看板面板自己管滚动，顶上和通知不跟着滚。
- **文档**：界面规范 10.2 按新界面重写，对标结论留在规范里；任务树设计稿第 9 节、统计规范、mock 场景说明、官网 Space 文档、更新日志跟着改。三版方向的 demo 选完删掉。

### 🧠 Design Intent (Why)

原来的列表在任务多了以后有三个问题：分组行和任务行长得一样，扫一眼分不出层次；看不到整块看板做到哪儿了；想知道某个成员手上有什么得自己找。大纲这一版把「在哪一块」（小节）、「做到哪儿」（分布条）和「具体哪条」（任务行）分成三种长相，右栏的宽度里一屏能同时看到。

图例当筛选，是因为分布条已经把五种状态摆出来了，再单独放一个「N 件卡住」按钮是同一件事说两遍。

行还是从树算出来的一张平的表：收起的分组不往下走，每层先挂 50 条。按成员看的索引一棵树只算一次，而且只在切到成员时才算。

统计里的颜色跟着改，是因为看板上做完改成灰、进行中改成绿以后，统计里「完成是绿、在做是蓝」会和隔壁标签说反。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只在浏览器 mock 场景（`?mock=space&pushes=off`，深浅色、480 宽）里看过，没在 Electron 里跑，也没接真实模型。mock 数据只有 15 条任务，几百上千条任务时小节吸顶、分页和按成员看的观感没有实测，只有单元测试。
- **遗留**：搜索这次没做。`space-member-header.test.tsx` 里「真实 ClientSessionStore 的 workspace-set 增量立即驱动成员头部新根」一条在这台 macOS 机器上不带这次改动也失败（CI 上是过的），和看板无关，没有处理。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/panel/BoardPanel.tsx`
- `apps/desktop/src/renderer/components/space/panel/BoardTaskRows.tsx`
- `apps/desktop/src/renderer/components/space/panel/BoardMemberRows.tsx`
- `apps/desktop/src/renderer/components/space/panel/BoardNotices.tsx`
- `apps/desktop/src/renderer/components/space/panel/BoardStatusBar.tsx`
- `apps/desktop/src/renderer/components/space/panel/TaskStatusIcon.tsx`
- `apps/desktop/src/renderer/components/space/panel/board-rows.ts`
- `apps/desktop/src/renderer/components/space/panel/board-member-rows.ts`
- `apps/desktop/src/renderer/components/space/panel/StatsPanel.tsx`
- `apps/desktop/src/renderer/components/space/SpaceRightPanel.tsx`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/design-docs/多智能体协作/agent-space-任务树.md`
