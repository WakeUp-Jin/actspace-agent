## [2027-01-01 17:43] | Task: 写 Space 任务树的设计稿

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（macOS VM，Apple silicon）`

### 📥 User Query

> 现在的看板太平淡了。Space 以后要协调上百甚至上千个成员，看板只是一张列表的话意义会很小。DeepSeek Harness 最近出了「任务树」，任务可以嵌套，这种结构才撑得起上千个 Agent。看板要重新升级：成员怎么领任务、协调 Agent 怎么写树，都要考虑。不着急实现，先讨论，但要先分析 DeepSeek Harness 的源码。
>
> （讨论后选定）子树负责人为主线，第一步先做只派不领的树，认领只留字段。按这个方向写设计稿：数据结构、工具、提示词、回报去向、界面草图。

### 🛠 Changes Overview

**Scope:** `docs`（只有文档，没有代码）

**Key Actions:**

- **DSH 源码调研**（`docs/references/dsh-task-tree-20261229.md`）：DSH 里任务树和 Team 看板是两套互不相通的东西。树只有一个写的人、子 Agent 不碰树；认领在平的 Team 看板里。记下了数据、工具、上限和放进上下文的量。
- **设计稿**（`agent-space-任务树.md`）：任务加 `parent`、`assignee` 可以没有、多一种「待派」；叶子才有状态，分组靠算。分三步：只派不领的树（新增 `board_plan`，`assign_task` 能派树上已有的任务，`board_read` 改成有界）、子树负责人（任务派给谁谁就负责下面的子树，结果通知改发给上级）、认领（只说明留的位置）。另有界面草图、存储和性能、不做的事、需要用户确认的十条、风险。
- **概念决策**：加 K8–K10（任务改成树、子树负责人为主线、分步做且认领以后再说），来源都是用户；层次表和「以后再做」跟着更新。
- **入口**：专题 README 登记设计稿，V1-05 开头加一句指向它，参考资料 README 登记调研。

### 🧠 Design Intent (Why)

只把列表画成树解决不了规模问题：每件活都由协调 Agent 派、每个成员每轮结束都通知它，瓶颈在它一个人身上。所以主线定成子树负责人，让每个 Agent 只面对自己下面的十来个下级。

第一步故意不动 K1、K2、K7：写树和派活分成两个工具，写树不发消息，所以「看板变化不叫醒人」不用改；树上没派人的任务叫「待派」，它等的是派活的人，不是来领的人。

设计稿里用户明确定的只有三条，其余都标成提议，没有写进概念决策。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：没有代码，没有可跑的东西。上限（6 层、一批 200 条、5000 条没做完的任务）是估的，实现前要用规模测试校。
- **遗留**：设计稿第 12 节的十条等用户确认；确认后再排执行计划。第二步的回报去向规则要在实现前拿几种出错的情况逐个走一遍。

### 📁 Files Modified

- `docs/design-docs/多智能体协作/agent-space-任务树.md`
- `docs/design-docs/多智能体协作/agent-space-概念决策.md`
- `docs/design-docs/多智能体协作/agent-space-V1-05-共享看板.md`
- `docs/design-docs/多智能体协作/README.md`
- `docs/references/dsh-task-tree-20261229.md`
- `docs/references/README.md`

## [2027-01-01 19:30] | Task: 实现 Space 任务树第一步（只派不领的树）

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（macOS VM，Apple silicon）`

### 📥 User Query

> 设计稿第 12 节的十条提议全部同意；树上可以有没派人的任务。不做工作包拆分，不并行，不调用子智能体：先写执行计划，然后一步一步做，做完一个再做下一个。都在同一个分支，只提一个 PR，每一步一个 commit。

### 🛠 Changes Overview

**Scope:** `@actspace/shared`、`@actspace/space-board`、`@actspace/tool-space`、`@actspace/space`、`@actspace/actspace-cli`、`@actspace/client`、`@actspace/desktop`、`docs`

**Key Actions:**

- **概念决策**：十条提议记为 K11–K17，来源是用户。
- **数据和存储**（`shared`、`space-board`）：任务加 `parent`，`assignee` 可以没有，状态多一种 `planned`（待派）。分组的状态和进度从叶子算。新记录 `tasks-planned`（一批一行）和 `tasks-cancelled`（取消分组），`task-updated` 新写的行只记变化的字段，旧文件原样回放。看板服务加三份索引（按上级、按成员、分组计数），一条叶子变化只沿上级链改计数。新方法 `planTasks`、`assignTask`、`query`、`openWorkOf`。从头算的 `buildBoardTree` 放在 `shared`，界面和用例共用。
- **工具和提示词**（`tool-space`、`actspace-cli`、`client`）：新工具 `board_plan`；`assign_task` 能派看板上已有的任务，消息没送到时改回原样；`board_update` 能挪位置，不再接受协调 Agent 传 `assignee`；`board_read` 改成按层读、读单条、按条件查、分页，不再一次返回全部任务。协调 Agent 和 Worker Agent 的系统提示、派活消息带上级路径。成员命令行 `actspace space board` 加同样的读参数。
- **结果通知**（`space`）：每条没做完的任务带所在分组和进度；成员最近做完的那条有上级时带一行；分组里还有待派的多一行提醒。任务都在第一层时文字和原来一样。
- **界面**（`desktop`）：右栏看板画成树：分组行带进度和卡住数，默认只看没做完的，「N 件卡住」能点，一层超过 50 条滚到底再挂，从别处跳过来时展开各级上级。动态里一批计划算一行。任务卡带上级路径。统计只数叶子、多一项「待派」。浏览器 mock 的「结算页改版」加了一棵树。
- **文档**：V1-05 改成带树的现行规范；设计稿标明第一步已实现，第 14 节记实现时改了什么；界面规范 10.1、10.2、统计、消息流收敛、V1-03 工具表、外部引擎命令表、留意事项（L10、L12，新增 L32）、官网 Space 页、发布记录、性能任务表（B1）。执行计划按规则删除。

- **合入 `main` 后修 CI**：`main` 上两个同一天合入的改动互相没对上，「桌面端测试」有两条用例在 `main` 自己的 CI 上也失败，这个 PR 跟着红。在这个 PR 里一起修了，只改用例，没动产品代码：状态胶囊的用例写的时候协调 Agent 还算进胶囊、点也没对读屏隐藏，现在改成用一个运行中的成员、按隐藏的元素找，断言的内容不变；交付卡的用例在右栏（懒加载）挂出来之前就去找它，改成等它出现。

### 🧠 Design Intent (Why)

这一步要解决的是「看不出整体」和「计划只能留在协调 Agent 的上下文里」。写树和派活分成两个工具，写树不发消息，所以「看板变化不叫醒人」不用改。

几处和设计稿原文不一样的取舍（完整的表在设计稿第 14 节）：

- 分组写进去的状态只有待派和取消。这样「能当上级的只有待派的任务」一条规则就管住了「派出去的任务不能再拆」。
- 换人只走 `assign_task`。`board_update` 只改看板不发消息，留着这条路会出现看板上是他的、他却不知道。
- 读看板和改叶子的工作量不能跟着任务总数涨，用计数用例钉住（500 条和 4500 条的看板上碰到的任务数一样），不量时间。
- 界面拿到的快照这一步仍然带全部任务。动态、成员一句话、任务卡都从整份快照里算，改成按层读是另一件事，登记到性能任务表。
- 界面上不放「更多」按钮：用户定过 Space 的流水里不要这类按钮，所以一层很多时滚到底自动接着挂。

没有写 learnings：这次没有反复踩到、读代码看不出来的教训。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 没有用真实模型跑过。协调 Agent 会不会按系统提示先 `board_plan` 再派活、拆出来的树好不好，都不知道（留意事项 L32）。建议开一个 Space，给一件要分几块做的事，看它写的树和后面的派活。
  - 没在 Electron 里跑，界面只在浏览器 mock 里看过浅色、深色和 480px 宽。截图比对和可访问性检查本机跑不了（基线只认 Linux x64），以 CI 为准。
  - 服务器成员和外部引擎成员用新参数读看板，只有单测和命令行用例，没有连真实服务器或真实的 Claude Code、Codex 试过。
  - 上限（6 层、一批 200 条、5000 条没做完的）只有规则和计数用例，没有在真实的大看板上用过。
- **遗留**：
  - 第二步（子树负责人）和第三步（认领）没有排。
  - 任务到几千条时界面的开销没量，见[性能任务表](../../exec-plans/perf-backlog.md) B1。
  - 本机（macOS、太平洋时区）跑 `pnpm test`，122 个单元里 120 个通过，没过的两个都和这次改动无关，没有动它们：`@actspace/context-background-tasks` 有一条用例在非东八区的机器上失败（设 `TZ=Asia/Shanghai` 就过）；`scripts/test/run-tests.test.mjs` 有一条覆盖率用例在 macOS 上失败，临时目录的 `/var` 和 `/private/var` 是同一个地方的两种写法，报告里的文件路径对不上。以 CI（Linux）的结果为准。

### 📁 Files Modified

- `packages/util/shared/src/space/board.ts`、`message.ts`、`stats-fold.ts`
- `packages/space/space-board/src/service.ts`、`tree.ts`、`texts.ts`
- `packages/space/tool-space/src/tools.ts`、`definitions.ts`、`texts.ts`、`gate.ts`、`command-manual.ts`、`entrance-plugin.ts`
- `packages/space/space/src/service.ts`、`texts.ts`
- `packages/local-entrance/actspace-cli/src/index.ts`
- `packages/client/client/src/sessions/space-tool-title.ts`
- `apps/desktop/src/renderer/components/space/panel/BoardPanel.tsx`、`BoardTaskRows.tsx`、`board-rows.ts`、`feed-model.ts`、`stats-model.ts`
- `apps/desktop/src/renderer/components/space/model/board-tree.ts`、`space-selectors.ts`、`space-store.ts`
- `apps/desktop/src/renderer/components/space/session/space-timeline.ts`、`blocks/TaskCard.tsx`
- `apps/desktop/src/renderer/mock/space-fixture.ts`
- `docs/design-docs/多智能体协作/agent-space-V1-05-共享看板.md`、`agent-space-任务树.md`、`front-space-V1-界面规范.md`、`front-space-统计.md`

