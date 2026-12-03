# R5：agent_message 叫醒的四种情况（只读调查）

路径前缀：`packages/core/agent-service/src/` 简写 `AS/`，`packages/core/runtime/src/harness/` 简写 `RT/`。

## 0. 现有机制一览

**MainAgentInbox**（`packages/core/agent/src/inbox.ts`）
- `enqueue`（:18-26）：写一条 `agent/inbox/spliced{operation:"enqueue"}` 进收信会话日志；`agent_message` 必须带 `senderId`（:22）。不 flush、不叫醒。
- `hasPendingNotifications`（:43）：有 `next-step` 且来源在 `INBOX_WAKE_SOURCES`（`packages/util/shared/src/runtime-v2/subagents.ts:44`，已含 `agent_message`）的未取来信。
- `claim`（:45）：取走并写 claim 记录。`discardAll`（:61）：失败/被停时只丢非叫醒类，叫醒类来信保留到下一轮。
- 内容格式 `<agent_message from=… role=…>` 由发信方拼（子智能体在 `packages/subagent/subagent/src/manager.ts:289` 用 `messages.agentMessage`），inbox 不管格式。

**两步之间插入**（运行中）
- `packages/core/agent-loop/src/loop.ts:160-168`：每一步开头 `inbox.claim({opensTurn})`，再组装请求，不打断工具。
- `loop.ts:251-252`：模型给最终回复时，`inbox.hasPendingNotifications()` 为真则这轮不结束（受 maxSteps 约束）。
- `loop.ts:141`：wake 轮开头若信箱已空（被前一轮读走）直接 0 步结束。
- 刚结束才到的：`AS/run-manager.ts:169-172` 每轮 `finally` 里再调一次 `wake()`。

**AgentService.wake**（`AS/service.ts:96-100`）
- 只做 `this.#sessions.get(sessionId)`；没有 manager 就直接 return（冷会话 = 空操作）；draining/closed 也 return。
- 有 manager 则 `manager.wake()`。没有「必要时打开」的版本。

**SessionRunManager.wake**（`AS/run-manager.ts:144-152`）
- 不叫醒的条件：`#waking`、`#wakeSuspended`、closed、maintenance、有活动 Run、`#failed`、`ledger.blocked`、`canStart()===false`（draining 或 rewind hold）；再看账本：`snapshot.paused` / 队列非空 / 有 running run / 信箱没有叫醒类来信，任一成立就返回。
- 叫醒方式：`submit("background-wake:<uuid>", {kind:"background-wake"})`，账本 `claim` 时不写 user/message（`task-ledger.ts:159`），Run 以信箱内容开局（`agent-factory-plugin.ts:289` 传 `wake:true`）。

**wakeSuspended 规则**（`AS/run-manager.ts:70-71, 88, 98, 171`）
- 现状是「一次」：只要一个 wake Run 结束时状态不是 completed（失败、步数上限、被停、被打断），`#wakeSuspended = true`（:171），之后 `wake()` 一律不动。
- 复位：用户消息 `submit`（:88，`isBackgroundWake` 为假）、`resume()`（:98）。纯内存，Run 管理器被放掉或应用重启即清零。
- 测试：`AS/test/background-wake.test.ts:74-81`（失败后第二次 wake 不再跑）。

**账本 paused**（`AS/task-projection.ts`）
- `finish` 非 completed（:81）、`operation-finish` 非 completed（:58）、`pause`（:90）、`recover`（:92-96，重启时把 running run 标 interrupted、claimed 任务标 interrupted）都置 `paused=true`。
- 失败、步数上限（loop 返回 `step-limit` → factory 映射为 `failed`，`agent-factory-plugin.ts:290`）、用户停止（`run-manager.ts:102-113` 先 `ledger.pause()` 再 abort）、重启打断，最后在账本上**都是同一个 paused**，没有区分「用户停下」与「失败/打断」。
- `TaskLedger.submit` 有 `resumeWhenIdle`（`task-ledger.ts:41,53-57`）：空闲且无队列时「接收 + resume」同一次提交；但只有用户消息会传（`run-manager.ts:90`：`userMessage && !active && !maintenance`），wake 任务不传。

## 1. 会话没打开过（冷）

现状
- 冷有两层：(a) 会话文件没打开：`RuntimeSessionController.resume`（`packages/core/runtime/src/session/session-controller.ts:343`）；(b) 打开了但没有 Run 管理器：`AgentService.#manager`（`AS/service.ts:186-210`）才会建，靠 `snapshot/submit/initialize` 触发。
- 空闲会话会被扫描释放：`session-controller.ts:373-399` 的 `isReleasable` + `release`，释放门是 `ManagedRuns.release`（`managed-runs.ts:117`）→ `AgentService.release`（`service.ts:167`）丢掉 manager。pin（`agent-runtime-plugin.ts:79`）只认运行中/有队列任务/运行中子智能体/后台任务，**信箱里有没读的来信不 pin**，所以带未读来信的会话会被放掉。
- 打开一个会话并建好 manager 的现成路径：
  - `ManagedRuns.run`（`managed-runs.ts:90-97`）：`sessions.resume` → `initialize`（= `service.snapshot` 建 manager）→ `configure`（内存里的模型设置）→ `service.submit`。
  - `ApplicationService.submitTask`（`AS/application.ts:183-191`）：`sessions.resume` + `service.submit`（manager 在 submit 里建）。
  - manager 的 `openSession` 端口（`managed-runs.ts:21-25`）：`sessions.getOpen ?? sessions.resume`，再 `background.reconcile(session)`（`agent-runtime-plugin.ts:72`：后台 Bash 标 lost + 子智能体 `recoverLost`）。
- 已有的「只能开会话不叫醒」的类似物：后台任务 `registry.ts:187-192`、子智能体发给父 `manager.ts:289-291`、重启通知 `agent-runtime-plugin.ts:203-207`。三者的 `wake` 都是 `service.wake`，**冷会话时空操作**。其中 `agent-runtime-plugin.ts:207`（评估变差要叫醒 Harness 工程师会话）现在就有这个缺口：会话刚被 `sessions.resume`，没有 manager，叫醒不生效。
- 模型配置：`ManagedRuns.#settings`（`managed-runs.ts:16, 49, 71-77`）只在内存，由渲染层每次提交前 `configure`（`apps/desktop/src/renderer/session/session-gateway.ts:108`）。冷会话（或重启后）没有设置，`readConfiguration` 只返回 `mode`（来自日志，`sessions.snapshot(session).agentMode`），模型缺省走 `descriptor.model`（`loop.ts:302`），即默认主模型。
- Harness：无需单独准备。每个 Run 在 `#execute` 里 `acquire("main")` 取租约（`run-manager.ts:212`，`managed-runs.ts:48`），不绑定会话。cwd、权限模式、Agent 模式都读自会话日志/头。

要改（最小）
1. `AgentService` 加 `async wakeSession(sessionId, opts)`：`await this.#manager(sessionId)`（会走 `openSession` → `sessions.resume` + reconcile + `TaskLedger.open` 恢复）再 `manager.wake(opts)`。保留原同步 `wake` 给现有调用方。注意 `#manager` 对子智能体会话/外部账本会拒绝（`service.ts:188,193`），Space 里的 Agent 是普通主会话，不受影响。
2. 叫醒前 Space 服务先 `ManagedRuns.configure(sessionId, {model, thinkingEnabled, reasoningEffort, selectedSkillIds})`，值取自该 Agent 的配置。`configure` 是同步内存操作，每次叫醒前都要调（重启/释放后会丢）。需要把 `ManagedRuns.configure/service` 通过 `AgentRuntime` 暴露给 `packages/space`（现在 `this.runs` 在 `agent-runtime-plugin.ts` 内部，`runs.service.wake` 只对内）。
3. 放进来信 → `await session.flush()`（`manager.ts:290` 的做法）→ 再 `wakeSession`。
4. 竞态：`resume` 到 `submit` 之间有一小段没有 pin，扫描可能放掉会话。窗口极小（requestSweep 是异步的），V1 可接受；要稳就给「信箱有叫醒类来信」加一条 pin（`addPin`），代价是被暂停的 Agent 会一直常驻。

## 2. 上一轮没正常结束 → 暂停

现状：见第 0 节账本与 wakeSuspended。叫醒被两道门挡住：`snapshot.paused`（`run-manager.ts:147`）和 `#wakeSuspended`（:145）。`submit` 的 `resumeWhenIdle` 对 wake 任务关闭（:87-90）。`resume()`（:94-101）需要客户端传 `revision`，是用户操作。

要改（最小，集中在 `run-manager.ts` + `task-ledger.ts`）
1. `SessionRunManager.wake(opts?: {resumePaused?: boolean})`：`resumePaused` 时跳过 `#wakeSuspended` 之外的 `paused` 门，改为：账本 paused 且队列为空、无 running/claimed 时，提交 wake 任务并带 `resumeWhenIdle:true`（`task-ledger.ts:53-57` 已支持「接收 + resume」同一次提交）。`submit` 内部要把 `userMessage` 与 `resumeWhenIdle` 拆开（现在 :90 写死 `userMessage && …`）。
2. 队列非空且 paused（用户停了之后又排了消息）：账本 `resumeWhenIdle` 会拒绝，保持暂停。这属于「用户的排队消息」，仍走用户 resume；Space 不覆盖，建议保持。
3. `AgentService.wake`/`wakeSession` 的 `opts` 往下透传。
4. `run-manager.ts:171` 的 finally 里自动 `this.wake()`（运行期间到的来信）建议**不带** `resumePaused`，只有「Space 投递来信」这个显式调用才带，避免失败的 Run 在 finally 里立刻重跑自己。代价：一轮失败时恰好留在信箱里的未读来信，要等下一条来信或下次重启扫描才被叫醒；如要补，可在 finally 里对「非用户停止」的失败再带 `resumePaused` 叫醒一次，由第 5 点的计数器兜底。
5. 步数上限当前算失败（映射为 `failed`），同样走上面的解除暂停路径，无需单独处理。

## 3. 用户按了停止

现状：`SessionRunManager.stop`（`run-manager.ts:102-113`）先 `ledger.pause()` 再 `controller.abort("host-stop")`，Run 以 `cancelled` 结束，若是 wake Run 还会触发 `#wakeSuspended = true`（:171）。账本上与失败一样是 paused。UI 的「停止」最终走 `application.ts:270` `service.stop`。

要改（最小）
1. 暂停本身用第 2 节的 `resumePaused` 解除即可，用户停止不需要单独通道（Q4 已定：来信照常叫醒）。
2. 失败计数里要把「用户停止」排除：在 `run-manager.ts` 的 finally（:169-173）里按 `controller.signal.reason`（`"host-stop"` / `"host-shutdown"` / 其他）区分，只有真失败才算连续失败。
3. 若要在界面上区分「用户停下」与「失败」（Q4 只要求行为一致，不要求展示），才需要给账本 `pause` 事件加原因；V1 不需要。
4. 判断点（请主会话确认）：用户停止瞬间，信箱里还有「在最后一步期间到达、尚未读取」的叫醒类来信。按第 2 节第 4 点，finally 里不自动重跑，这条来信留在信箱，等下一条来信或重启扫描叫醒；用户刚点停止就立刻被重新叫起来体验会很怪，所以建议这样处理。

## 4. 应用重启后信箱里有未处理来信

现状
- 重启后没有任何「扫描信箱并叫醒」的入口：manager 是按需建的；`TaskLedger.open`（`task-ledger.ts:21-32`）仅当队列非空或有 claimed 任务时写 `recover`（paused，run/任务标 interrupted）；`#wakeSuspended` 重置为 false。空闲退出的会话重启后 `paused` 保持原值（可能为 false），但没人调 `wake`。
- 启动路径：`agent-runtime-plugin.ts:186` `deliverRestartNotices`（写通知但叫醒无效，见第 1 节）；`launch.ts:21` 转调同一函数。会话索引扫描只建摘要（`session-controller.ts:125,245`），不打开会话。
- 被重启打断的那一轮：claim 在步开头已写盘（`inbox.ts:48`），信箱里它读走的来信已不算未读，所以重启扫描不会重复叫醒它；这与 V1-04 Q5「被打断的轮不自动重跑，通知协调 Agent」一致。后台 Bash 的 lost 处理在会话打开时 `reconcile`（`registry.ts:133-152`）完成，同样不叫醒。

要改（最小）
1. Space 服务启动时遍历未归档 Space 的成员会话（不要扫全量会话，符合 perf 规范），对每个：`sessions.resume` → `new MainAgentInbox(session).hasPendingNotifications()` → 为真则 `configure` + `wakeSession(id, {resumePaused:true})`。`resume` 里 `applySessionRecovery` 与 `reconcile` 会先修好日志。
2. 扫描要放在 Harness/会话运行时初始化完成之后（`deliverRestartNotices` 之后同位置，或 Space 插件的 `initialize` 里）；`canStart` 在 draining 时为 false，已有保护。
3. 一次性扫描完，后续靠投递时的显式叫醒；不需要常驻轮询。

## 5. 「连续失败几次就不叫」的改法（Q5 放宽为连续两次）

现状：一次（见第 0 节）。
要改：`run-manager.ts` 把 `#wakeSuspended: boolean` 换成 `#wakeFailures: number`。
- wake Run 结束且 `state !== "completed"` 且不是用户停止/应用退出 → `+1`；`>= 2` 才进入暂停（这时 `wake()` 在 Space 的显式叫醒下也不再动，等用户消息或 `resume`）。
- 任何 Run 以 completed 结束、用户消息 `submit`（:88）、`resume()`（:98）→ 归零。
- 计数在内存，管理器被放掉或重启即清零（可接受：重启扫描会重新叫醒一次，仍有计数兜底）。
- 现有测试 `background-wake.test.ts:74-81` 需要改成「第一次失败后仍可再叫一次，第二次失败后不再叫」。
- 注意：该规则对所有 wake（后台任务、子智能体）同样生效，改的是全局行为，不只 Space；若要只放宽 Space 的来信，计数器按「显式 resumePaused 叫醒」单独计。建议直接全局放宽，行为更简单。

## 摘要中需要主会话拍板的点
- 用户停止时刻信箱里恰有未读来信：是否 finally 立即重跑（本报告建议不重跑，等下一条来信/重启扫描）。
- 全局放宽 vs 只放宽 Space 来信的失败计数（建议全局）。
- 是否给「信箱有未读叫醒类来信」加 pin 防止被空闲释放（V1 建议先不加）。
- 顺带发现：`agent-runtime-plugin.ts:207` 现有的重启后叫醒在冷会话上是空操作；`wakeSession` 做好后可一并修。
