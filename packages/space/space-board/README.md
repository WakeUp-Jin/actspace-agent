# Space 看板

Host 全局的 `space.board`（`SPACE_BOARD_SERVICE`）。`BoardManager` 实现共享包的 `SpaceBoardService`：每个 Space 一份 `board.jsonl`（建在追加存储上，位于 Space 目录下），折叠成内存状态；任务编号 T1…，通知编号 N1…。

任务是一棵树：任务可以有上级（`parent`），最多 6 层。下面有没取消的子任务的是分组，分组的状态和进度从叶子算，不能直接改，只能取消。任务可以先计划、后派人：`planTasks` 一次建一批嵌套的「待派」任务（最多 200 条，一行记录，要么都在要么都不在），`assignTask` 把已有的任务派给成员或改派，`addTask` 建一条并直接派出去。没做完的任务最多 5000 条。

- 往下挂任务的上级必须是待派的（分组，或者还没派人的任务）。派出去的任务不能再拆；要拆先由协调 Agent 把它的状态改回 `planned`（收回）。
- 取消一个分组：下面没做完的一起取消，做完的不动，写成一行 `tasks-cancelled`。取消了的分组先改回 `planned`，下面的任务才能改回来。
- `query` 读看板的一部分：某一层（默认根这一层，可以往下带 1 到 3 层）、一条任务连同它的各级上级、按状态或负责人查；都带整块看板的计数，按 `limit` 和 `cursor` 分页。`read` 仍然返回整份快照，给界面和统计用。
- `openWorkOf` 返回一个成员名下没做完的任务，和这些任务所在分组的进度；结果通知用它。
- 索引在 `src/tree.ts`：按上级找子任务、按成员找没做完的任务、每个分组的计数，每次变化只改这一条和它的各级上级。改一条叶子、查一个成员的任务、读一层，工作量都和看板上的任务总数无关，由 `src/test/board-tree-growth.test.ts` 计数钉住；它和从头算的 `buildBoardTree`（`@actspace/shared`）结果一致，由 `src/test/board-tree.test.ts` 的随机操作用例钉住。
- `task-updated` 新写的行只记变化的字段；旧文件里带整条任务的行照常回放。`doneAt`、`assignedAt`（派给现在这个人的时间）、`planSeq`（由哪一次 `planTasks` 写进来）在回放时算出，不写进文件。

- 每个 Space 的写入串行排队：权限和编号的判断总是看到上一次追加之后的状态。内存状态只在落盘成功后更新；日志失败后保持失败，不会出现内存领先于磁盘。
- 启动时回放；半写的尾部被切掉（证据存到 `recovery/`），其余记录照常使用。
- 权限（V1-05 第 3 节）：协调 Agent 可计划、建、派任务，改任何任务，发布和撤回任何通知；Worker 只能改自己任务的状态和备注（不能改成 `planned`）、发布通知、撤回自己的通知。被拒时抛 `BoardPermissionError`，带原因。没有变化的更新不写日志。
- `noticeDigest` 同步、只读内存：最新 20 条未撤回的通知，带版本号。版本号是最近一次影响通知的变更的序号，任务变化不影响；从未有通知时为 0。未加载的 Space 返回空摘要（版本 0），所以读取方应先 `read` 一次让它加载。
- 每次变更向 `observe` 的监听者发 `board-changed`；监听者出错不影响写入。
- 长度上限：标题 200、详情 20000、备注 2000、通知 2000 字符。
- `forget(spaceId)` 在 Space 被删除时关闭日志并拒绝再加载；`dispose()` 关闭全部日志。状态都在实例内，同一插件装两份互不影响。

`createBoardSkeleton()` 保留给不需要真实看板的 Space 测试，所有写入抛 `NOT_IMPLEMENTED`。

插件注入 `actspace.host.session` 取数据根目录。

## Host 协议

全局 Space 入口统一登记 `spaces.board`，调用本包的 `space.board.read`。来访 Worker 的 `board_read` 由当前任务的回程交给来源服务。
