# Space 看板

Host 全局的 `space.board`（`SPACE_BOARD_SERVICE`）。`BoardManager` 实现共享包的 `SpaceBoardService`：每个 Space 一份 `board.jsonl`（建在追加存储上，位于 Space 目录下），折叠成内存状态；任务编号 T1…，通知编号 N1…。

- 每个 Space 的写入串行排队：权限和编号的判断总是看到上一次追加之后的状态。内存状态只在落盘成功后更新；日志失败后保持失败，不会出现内存领先于磁盘。
- 启动时回放；半写的尾部被切掉（证据存到 `recovery/`），其余记录照常使用。
- 权限（V1-05 第 3 节）：协调 Agent 可建任务、改任何任务、发布和撤回任何通知；Worker 只能改自己任务的状态和备注、发布通知、撤回自己的通知。被拒时抛 `BoardPermissionError`，带原因。没有变化的更新不写日志。
- `noticeDigest` 同步、只读内存：最新 20 条未撤回的通知，带版本号。版本号是最近一次影响通知的变更的序号，任务变化不影响；从未有通知时为 0。未加载的 Space 返回空摘要（版本 0），所以读取方应先 `read` 一次让它加载。
- 每次变更向 `observe` 的监听者发 `board-changed`；监听者出错不影响写入。
- 长度上限：标题 200、详情 20000、备注 2000、通知 2000 字符。
- `forget(spaceId)` 在 Space 被删除时关闭日志并拒绝再加载；`dispose()` 关闭全部日志。状态都在实例内，同一插件装两份互不影响。

`createBoardSkeleton()` 保留给不需要真实看板的 Space 测试，所有写入抛 `NOT_IMPLEMENTED`。

插件注入 `actspace.host.session` 取数据根目录。

## Host 协议

全局 Space 入口统一登记 `spaces.board`，调用本包的 `space.board.read`。来访 Worker 的 `board_read` 由当前任务的回程交给来源服务。
