# Agent application service

Host 内唯一的 Session 任务调度所有者。依赖结构化 `RunFactory` 和 `RunLease`，不导入默认 Loop 或 Runtime。

- `task-ledger.ts`：串行 Journal mutation、持久回执、内容去重、CAS revision、领取和恢复。
- `task-projection.ts`：只投影 owning Session 的任务；fork 不继承活动队列。
- 编辑重发在占住会话后核对历史代次和最新轮次。过期时保留队列与后台工作，重复提交按已有回执处理。回退后从新日志头读取代次并随任务快照返回。
- `run-manager.ts`：每会话一个执行槽；开始时选 Harness，停止并等待清理后归还租约。
- `execution-budget.ts`：审批等待暂停执行预算，绝对 deadline 保持生效。
- `service.ts` 管理每条会话的调度器。提交、唤醒、恢复和独占操作从取得调度器之前开始计数，完成或报错时各自释放。等待准入、读取配置和任务落盘期间，即使队列仍为空，Runtime 也不能按空闲会话回收。打开 Session 不创建 Loop。
- `codec.ts`：纯 required codec 入口；未知读取器不能忽略这些事件继续执行。

接纳必须 append + flush 成功后才回执和调度。`submissionId` 去重只保证任务接纳，不保证工具外部副作用恰好一次。终态后结果等待者还要等 Run 清理与租约释放完成；清理失败阻断后续运行。

编辑重发回退对外部引擎 Agent 的会话抛 `RewindError("REWIND_UNAVAILABLE")`：引擎那边的会话退不回去。

状态变化观察通知为 `emit`，不能代替服务调用的持久化屏障。`/compact` 通过同一执行槽运行管理操作，不创建 Loop Run。窗口重载只读取 Host 投影；Host 重启将已领取任务标记中断，识别原来的暂停、停止及队列状态，再决定续跑。

未领取的引导在人工撤回、Run 终止或 Host 恢复时，解除目标 Run 并回到普通队首；同批多条保持原队列中的相对顺序，任务身份和 submissionId 不变。该转移通过 required `plugin/actspace.agent-service/queue-return` v1 事件（`placement: front`）持久化，与结束或恢复事件同批 append、flush 后才发布快照。历史 v1 `task/designate`、`run/finish`、`queue/recover` 的重放顺序保持原样；不认识新事件的旧读取器只能浏览，不能继续调度。领取和撤回仍走同一串行 lane 和 revision 校验，已领取内容不能再返回队列。

验证：`pnpm --filter @actspace/agent-service test`。

## 服务重启

`RestartCandidates` 在接纳前更新主目录下的 `run/restart-candidates.json`，写入完成后才移除空闲会话。清单只用于定位，损坏或缺失时从会话日志重建。启动由 Runtime 调用 `recoverSession`，每条会话仍只有一个运行槽。

`TaskLedger.restart` 根据原轮次编号去重，写入队首任务、原任务引用、通知编号和尝试次数。通知已入箱时不重复投递。续跑按实际开跑计数，连续三次中断后等待用户操作。用户停止、原先暂停、Space 挂起分别处理。来访成员由执行方恢复，续跑沿原任务引用取调用编号。见 `src/test/task-ledger.test.ts` 和 `src/test/wake-session.test.ts`。

`TaskLedger.open` 按任务编号补齐已领取但尚未写入的用户消息。续跑的开始记录一旦落盘即计一次尝试。`submission(id)` 从当前投影按提交编号查询任务。取得运行资源前收到停止时，调度器先把取消和暂停写入同一条停止记录，写入失败会向调用者报错。

还有下一次续跑时，未读通知随任务转交。停止、取消、完成、失败或第三次续跑中断时，账本只撤掉这条链的未读通知。只落盘了终态或部分撤信时，重开先补撤其余通知。

调序不改变通知的归属。续跑任务可调整先后，不能插入另一轮。重复停止按已落盘的轮次号确认原任务已停止。Space 新结果可以解除单次失败造成的暂停，主动暂停和连续两次叫醒未完成仍等用户操作。
