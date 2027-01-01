# Space 任务树第一步：只派不领的树

## 目标

看板上的任务从平的列表变成树：协调 Agent 用 `board_plan` 一次写一批「待派」的任务，再用 `assign_task` 把叶子派出去；分组的状态和进度从子任务算；读看板有界；右栏「看板」画成能展开收起的树。写树和派活的仍然只有协调 Agent，成员不领、不碰树。

## 范围

- 包含：[Space 任务树](../../design-docs/多智能体协作/agent-space-任务树.md)第 5、6、9、10 节（数据、第一步的工具和提示词、界面、存储和性能）。
- 不包含：第 7 节子树负责人、第 8 节认领；用户在看板上增删改；任务依赖、权重、定时报告；界面快照按层读（见「决策记录」）。

## 背景

- 相关文档：
  - [Space 任务树](../../design-docs/多智能体协作/agent-space-任务树.md)：设计，第 12 节的十条已由用户确认（概念决策 K11–K17）。
  - [V1-05 共享看板](../../design-docs/多智能体协作/agent-space-V1-05-共享看板.md)：看板现在的行为，最后一步改成带树的现行规范。
  - [界面规范](../../design-docs/多智能体协作/front-space-V1-界面规范.md)第 10.2 节、[Space 统计](../../design-docs/多智能体协作/front-space-统计.md)。
  - [前端新功能开发清单](../../design-docs/frontend/front-新功能开发清单.md)、[性能与内存约定](../../coding-standards/perf-memory-conventions.md)、[测试策略](../../design-docs/agent-plugin-runtime/agent-testing.md)。
- 相关代码路径：
  - 类型和纯函数：`packages/util/shared/src/space/board.ts`、`stats-fold.ts`、`message.ts`
  - 看板服务：`packages/space/space-board/src/`
  - 工具和提示词：`packages/space/tool-space/src/`（`tools.ts`、`definitions.ts`、`texts.ts`、`gate.ts`、`command-manual.ts`、`entrance-plugin.ts`）
  - 成员命令行：`packages/local-entrance/actspace-cli/src/index.ts`
  - 结果通知：`packages/space/space/src/service.ts`、`texts.ts`
  - 对话里的工具行：`packages/client/client/src/sessions/space-tool-title.ts`
  - 界面：`apps/desktop/src/renderer/components/space/`（`panel/BoardPanel.tsx`、`panel/TaskStatusIcon.tsx`、`model/space-selectors.ts`、`model/space-store.ts`、`blocks/TaskCard.tsx`、`panel/stats-model.ts`）、`apps/desktop/src/renderer/mock/`
- 已知约束：
  - 用户要求：主会话按顺序一步一步做，不并行、不派子智能体；全部提交在 `cursor/space-task-tree-0afd` 一个分支、一个 PR，每一步一个 commit。
  - `board.jsonl` 旧文件必须能原样回放；不做降级兼容（K17）。
  - K1、K2 的「不做认领」、K7 在这一步都不变：`board_plan` 不发消息、不叫醒人；只有协调 Agent 能加任务。

## 风险

- 风险：`assignee` 从必填变成可以没有，界面和工具里所有读它的地方都要处理；漏一处就是运行时报错。
  - 缓解方式：类型改成可选后让 `pnpm typecheck` 把每一处都指出来，不用 `!` 压掉。
- 风险：增量维护的分组计数和从头算的结果不一致。
  - 缓解方式：`shared` 里留一个从头算的纯函数 `buildBoardTree`，看板服务的用例在一串随机操作后逐个分组比对两边的计数；重启回放后再比一次。
- 风险：`board.jsonl` 新记录写坏了，旧看板打不开。
  - 缓解方式：用现有格式写一份旧文件做回放用例；新记录各有一条「写入 → 关闭 → 重开 → 状态相同」的用例。
- 风险：界面变了，截图比对在 CI 上失败（本机不是 Linux x64，比不了）。
  - 缓解方式：推上去后从 CI 的 artifact 看差异图，确认都是想要的变化再换基线。

## 步骤

按顺序做，每一步一个 commit，做完跑那一步的验证再做下一步。执行者都是主会话。

| 步 | 做什么 | 主要改动 | 验证命令 |
|---|---|---|---|
| 1 | 数据和存储 | `shared`：`BoardTask` 加 `parent`、`assignedAt`、`planSeq`，`assignee` 可选，状态加 `planned`；`BoardChange` 加 `tasks-planned`、`tasks-cancelled`；纯函数 `buildBoardTree`（子任务表、分组计数、有效状态、上级路径）；统计只数叶子。`space-board`：新记录、`task-updated` 只记变化的字段、回放、规则检查、按上级和按成员的索引、增量计数，新方法 `planTasks`、`assignTask`、`query`、`openWorkOf`（替掉 `openTasksOf`）。其他包只改到能编译、行为不变 | `pnpm --filter @actspace/shared test`、`pnpm --filter @actspace/space-board test`、`pnpm typecheck` |
| 2 | 工具和提示词 | `tool-space`：新工具 `board_plan`；`assign_task` 接受 `taskId` 和 `parent`，消息没送到时回到原来的状态；`board_update` 加 `parent`、去掉 `assignee`；`board_read` 按层读、查单条、按条件查、分页。协调 Agent 和 Worker Agent 的系统提示、派活消息带上级路径。成员命令行 `actspace space board` 加同样的读参数。对话里 `board_plan` 的一行 | `pnpm --filter @actspace/tool-space test`、`pnpm --filter @actspace/actspace-cli test`、`pnpm --filter @actspace/client test`、`pnpm --filter @actspace/tool-space-remote test` |
| 3 | 结果通知 | `space`：结果通知里每条未完成任务带所在分组和进度，分组里还有待派的多带一行；本机和远程两条路径都改 | `pnpm --filter @actspace/space test`、`pnpm --filter @actspace/runtime test -- space` |
| 4 | 界面 | 右栏看板画成树（分组行、进度、卡住数、默认展开第一层、只看没做完的、定位时展开上级、子任务多了滚动接着挂）；待派的图标和文字；动态里一批计划算一行；任务卡带上级路径；统计只数叶子、多一种待派；mock 数据加一棵树 | `pnpm --filter @actspace/desktop typecheck`、`pnpm --filter @actspace/desktop test`、`pnpm check:frontend-tokens`、`pnpm check:frontend-theme`、浏览器 mock 里看浅色、深色、480px |
| 5 | 文档和收尾 | V1-05 改成带树的现行规范；设计稿标明第一步已实现；界面规范 10.2、统计、留意事项、包 README、官方文档 Skill 的工具参考；发布记录；history；按[计划指南](../../PLANS_GUIDE.md)删除本计划 | `pnpm check:docs`、`pnpm check:repo`、`pnpm typecheck`、`pnpm --filter @actspace/desktop build:electron`、`pnpm test` |

各步的契约以步骤 1 落在 `packages/util/shared/src/space/board.ts` 的类型为准，后面的步骤不另外发明类型。

### 步骤 1 的规则（看板服务检查）

- 能当上级的任务：没取消、没做完，而且是分组，或者是待派的叶子。派给了人的叶子不能当上级（K14）。
- 深度最多 6 层；一次 `planTasks` 最多 200 条；没做完的任务（待派、已派、进行中、卡住）最多 5000 条。
- 状态和 `assignee` 的关系：待派没有 `assignee`；已派、进行中、卡住必须有；做完、取消两种都行。协调 Agent 把一条任务改回待派，就是收回，`assignee` 清掉。
- 分组（下面有没取消的子任务）：不能直接改状态，只能取消；取消时下面没做完的一起取消，记成一行 `tasks-cancelled`。取消了的任务连同它下面的，不计入上级的进度。
- 取消了的分组不能直接改回来；上级已取消的任务不能重新打开。
- 挪位置（改 `parent`）：不能挪到自己的子树里，新位置要满足「能当上级」和深度上限。
- Worker Agent 的权限不变：只能改派给自己的那条的 `status` 和 `note`，不能改成待派。

## 验证方式

- 命令：每一步的命令见上表；最后一步跑[默认验证顺序](../../design-docs/agent-plugin-runtime/agent-testing.md#默认验证顺序)里的全量。
- 规模：`space-board` 里一条计数用例，在 500 条和 5000 条任务的树上各做一次「叶子改状态」「查成员名下未完成任务」「默认读看板」，比较碰到的任务数，不量时间。
- 手工检查：浏览器 mock 打开 Space，看板的树在浅色、深色、480px 下的样子；展开收起、只看没做完的、从动态跳到一条深层任务。
- 没法在这里验的：真实模型会不会按提示词先 `board_plan` 再派活、拆出来的树好不好。记进 history 的「未验证」。

## 失败和回退

- 每一步是一个独立的 commit。某一步的验证过不了又修不好，`git revert` 那一个 commit，前面的步骤保持可用：步骤 1 做完后旧工具照常工作（行为不变），步骤 2 做完后界面仍按列表画（多出来的待派任务按普通任务行显示）。
- 新格式的 `board.jsonl` 只有在协调 Agent 第一次用了新工具之后才会出现；回退代码前已经写入新记录的 Space，旧代码会拒绝打开看板（文件不会被改），需要重新升级才能读。

## 进度记录

- [x] 确认范围：第一步，顺序执行，一个 PR。
- [x] 步骤 1：数据和存储。`shared`、`space-board` 的用例和 `pnpm typecheck`、`pnpm test:changed` 通过（`@actspace/context-background-tasks` 有一条用例在非东八区的机器上失败，和这次改动无关）。
- [x] 步骤 2：工具和提示词。`tool-space`、`actspace-cli`、`client`、`tool-space-remote`、`space-board`、`space`、`runtime` 的用例和 `pnpm typecheck` 通过。
- [x] 步骤 3：结果通知。`space-board`、`space` 的用例和 `pnpm --filter @actspace/runtime test -- space` 通过。
- [x] 步骤 4：界面。`@actspace/desktop` 的 `typecheck`、`test`（398 个文件）和 `pnpm check:frontend-tokens`、`check:frontend-theme`、`check:renderer-bridge`、`check:hot-path-reads`、`check:scale-tests` 通过；浏览器 mock（`?mock=space&pushes=off`）看过浅色、深色和 480px 宽的看板、动态里的计划行、统计。没在 Electron 里跑。
- [ ] 步骤 5：文档和收尾。

## 决策记录

- 2027-01-01：用户确认设计稿第 12 节的十条提议，记为概念决策 K11–K17。
- 2027-01-01：用户要求不做工作包拆分和并行，主会话顺序执行，不派子智能体；所有提交在一个分支一个 PR，每步一个 commit。所以本计划用「步骤」代替模板里的「工作包」表。
- 2027-01-01：这一步只做设计稿的第一步。第二步（子树负责人）要改结果通知发给谁，是设计里最容易出错的地方，等第一步用起来再单独排。
- 2027-01-01：界面拿到的看板快照这一步仍然带全部任务和具体要求，不改成按层读。原因：动态、成员一句话、任务卡都从整份快照里算，改成按层读要加一条桌面桥接口并重写这几处，和「把看板变成树」是两件事。任务到几千条时的界面开销登记到[性能任务表](../perf-backlog.md)。
- 2027-01-01：`task-updated` 新写入的行只记变化的字段，不再带整条任务（设计稿第 10 节原先说「先量再改」）。原因：这一步本来就要动记录格式，一起改掉比以后再迁一次省事；旧行照常回放。
- 2027-01-01：任务多记两个回放时算出的字段：`assignedAt`（派给现在这个人的时间，界面的派活行和「平均做完」用它）和 `planSeq`（由哪一次 `board_plan` 写进来的，界面据此把一批计划画成一行）。都不写进文件。
- 2027-01-01（步骤 1）：下面有子任务的任务，写进去的状态只有待派和取消两种，显示的状态从子任务算。由此得出几条细则：往下挂任务的上级必须是待派的（分组，或者还没派人的任务），派出去的、做完的、取消的都不行；分组全做完之后还能往下加任务，加了它就不再是做完；取消一个分组时，下面没做完的一起取消、做完的不动，写成一行 `tasks-cancelled`；取消了的分组只能先改回待派，下面的任务再一条一条改回来。
- 2027-01-01（步骤 1）：协调 Agent 把任务的状态改成 `planned` 就是收回（去掉负责人）；成员不能改成 `planned`，做不了就标卡住。没派人的任务不能是已派、进行中、卡住。
- 2027-01-01（步骤 1）：按层读看板时，每一层没做完的排在前面、做完和取消的排在后面，各自按编号；工作量和这一层的任务数成正比，和看板总数无关。按状态或负责人查要把全部任务过一遍（查某个成员没做完的任务除外，有索引）。这些数由 `space-board` 的 `board-tree-growth.test.ts` 计数钉住，500 条和 4500 条的看板上同一个操作碰到的任务数一样。
- 2027-01-01（步骤 2）：换人只走 `assign_task` 填 `taskId`，`board_update` 不再接受协调 Agent 传 `assignee`（回一句让它用 `assign_task`）。原因：换人必须让新负责人收到消息，`board_update` 只改看板不发消息，留着这条路会出现「看板上是他的，他却不知道」。
- 2027-01-01（步骤 2）：`assign_task` 派已有任务时消息发不出去，任务改回派之前的样子（原来待派的回到待派，原来有人的还给原来的人），不取消。新建的任务发不出去仍然取消，和原来一样。
- 2027-01-01（步骤 2）：`board_read` 不带参数时，成员除了第一层还会得到自己名下没做完的任务（`mine`），因为成员的任务多半在树的深处，只给第一层它找不到自己的活。看板服务多一个只读通知的 `notices()`，`board_read` 不再为了通知去取整份快照。
- 2027-01-01（步骤 2）：`board_update` 的 `parent` 传空字符串表示挪回第一层（工具参数里没有 null）。`assign_task` 的结果详情多带任务标题，派已有任务时对话里那一行从结果里读标题。
- 2027-01-01（步骤 3）：结果通知除了「名下没做完的任务」带上级进度，还带成员最近做完的一条任务（有上级时才带）。原因：成员把任务标成做完之后，它就不在「没做完」里了，只按没做完的任务带上级进度，恰好在「做完一条、该派下一条」的时候什么都看不到。看板只为每个成员记一个「最近做完」的编号，不扫他做过的任务。任务都在第一层时通知一字不变。

## 执行模式

交互模式。主会话顺序执行，不派子智能体。

## 执行文档

不另写执行文档。进度和决定记在上面的「进度记录」「决策记录」里。

## 收尾

按[计划指南](../../PLANS_GUIDE.md)「计划完成时」收尾：长期规则写进 V1-05 和设计稿，未验证项和遗留写进 history 和 PR 描述，界面快照的性能项进[性能任务表](../perf-backlog.md)，然后删除本计划和[索引](../README.md)登记。
- 2027-01-01（步骤 4）：看板默认只看没做完的，做完和取消的任务用右上角的开关放出来；「N 件卡住」是个按钮，点了只看卡住的。默认展开第一层里没做完的分组，再往下要自己点开。一层超过 50 条时滚到底自动再放 50 条，不放「更多」按钮（用户定过：Space 的流水里不要这类按钮）。
- 2027-01-01（步骤 4）：展开的分组在自己那一行下面显示具体要求（最多三行），不做成第二个展开箭头。任务换过人时，对话里只有最后一次 `assign_task` 画成派活行，之前那次留成普通的工具行，之前那封信留成普通的信。一批计划在动态里是一行，对话里不画（对话里已经有 `board_plan` 那一行工具调用）。统计的图例多一项「待派」，只数叶子任务。
