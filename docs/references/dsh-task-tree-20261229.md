# DeepSeek Harness 任务树与 Team 看板源码调研

依据：DeepSeek Harness（DSH）公开仓库的快照，提交 `c66d0951286d8351e85186dc50d660ae2703ba4c`（2026-12-29）。以下路径都相对那个仓库，不是本仓库路径。只读了源码和它自带的说明，没有启动 DSH 应用，结论只代表这个快照。

这份调研是 [Space 任务树](../design-docs/多智能体协作/agent-space-任务树.md)的依据。我们采用哪些、不采用哪些，以那份设计为准。

## 先分清两套东西

DSH 里和「任务」有关的实现有两套，互相不引用：

| | 任务树 | Team 看板 |
| --- | --- | --- |
| 包 | `packages/experimental/timeline`（实验功能，默认关闭） | `packages/team/agent-team`、`packages/team/tool-agent-team` |
| 形状 | 树：任务带 `parent` | 平的：任务之间用 `blockedBy` 连成依赖图 |
| 谁能写 | 只有拥有这份计划的那个 Agent | 团队里任何成员 |
| 有没有认领 | 没有 | 有：`claim` / `release` |
| 给谁看 | 用户，和写计划的 Agent 自己 | 团队成员之间 |

所以「DSH 的任务树」回答的是一个 Agent 怎么把自己的长任务拆开、让用户看进度；它不回答多个成员怎么分活。分活在 Team 看板里，而那块看板是平的。

## 任务树

### 数据

任务字段在 `src/records.ts`：`id`（模型自己起的稳定 id）、`parent`、`title`（最长 120）、`description`（320）、`status`、`done`（`[已完成, 总量]`）、`timeShare`（权重）、`remaining`（预估剩余时间）、`note`（400）、`details`（4000）、`priority`。

状态有六种：`pending`、`active`、`paused`、`blocked`、`done`、`retired`。

只有叶子的状态是写进去的。分组（有子任务的任务）的状态和进度由 `src/tasks.ts` 的 `measureAll` 从子任务算出：

- 子任务全部 `done`，分组是 `done`；否则有一个 `active` 就是 `active`；否则有 `blocked` 就是 `blocked`；否则有 `paused` 就是 `paused`；其余是 `pending`。`retired` 的子任务不参加计算。
- 进度按 `timeShare` 加权平均。
- 直接改分组的状态会被拒绝。

### 工具

`src/tools.ts` 里五个工具：

| 工具 | 做什么 |
| --- | --- |
| `timeline_tree` | 新建、改名、切换一棵树 |
| `timeline_tasks` | 一次提交一批任务的增删改。整批要么全成要么全不成；父任务和子任务可以放在同一批里，因为 id 是模型起的 |
| `timeline_pull` | 按优先级取下一件该做的事 |
| `timeline_read` | 读树 |
| `timeline_reply` | 处理完用户在任务上发起的一条讨论（比如要求暂停、继续）之后存一句回复 |

`patchTasks` 在写入前检查：不认识的 `parent`、成环、把有子任务的任务当叶子改。

上限在 `src/config.ts` 和 `src/defaults.ts`：一棵树 500 个任务，一个会话 30 棵树，一次写入 2 MiB。

### 子 Agent 不碰树

`src/delegation.ts`：来源是子 Agent 的会话，五个工具全部禁用。子 Agent 拿到的是一段说明，要求它做完后在回复里写一行 `Timeline: tree=<id>; tasks=<ids>`，由派它的那个 Agent 读到之后自己去改树。

也就是说，不管派出去多少个子 Agent，树只有一个写的人。

### 放进上下文的量

`src/guidance.ts`：每轮开头只带最多 12 条没做完的叶子，加上它们的上级分组。整棵树要用 `timeline_read` 才读得到。

`src/reminders.ts`：连续 24 次迭代没有更新树，就提醒一次。

### 给用户的部分

- `client/TaskTree.tsx`：可以展开收起的树，每个分组有进度条和各状态的数量。
- 用户可以给任务设 P0–P3 优先级（子树继承），可以要求暂停、恢复（`src/controls.ts`）。
- 定时生成进度报告，并按周期往上汇总（`src/periods.ts`）。

## Team 看板

`packages/team/agent-team/src/task-board.ts`、`types.ts`、`task-graph.ts`。

- 任务是平的，字段有 `owner`、`blockedBy`、`writeScopes`（打算改哪些文件，只是提示，不拦）、`revision`。
- 操作：`claim`、`release`、`edit`、`set_dependencies`、`complete`、`reopen`、`reassign`、`delete`。写的时候带 `revision`，和当前的不一致就失败。
- 任何成员都能加任务。认领的条件是任务还没人做、它依赖的任务都做完了。只有 Lead 能改派。
- 上限 256 个任务；列表分页，一页最多 100 条。
- 任务变化不叫醒任何 Agent。成员不干了，它名下的任务也不会自动放出来。

## 对我们有用的几点

1. 叶子才有状态、分组靠算，这样上层永远不会和下层对不上。
2. 一次调用写一批，整批原子。写一棵树不需要几十次工具调用。
3. 上下文里只放有界的一小段，整棵树按需读。
4. DSH 把「树」和「认领」放在两套东西里，没有一套同时做到。它的树只有一个写的人，规模上限是几百个任务，不是为上千个成员设计的。
