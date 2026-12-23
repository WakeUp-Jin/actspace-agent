# Task、Run 与 Harness 的生产接线

当前契约包含 P2 统一任务、P3 Harness 控制和 P4 独立 Host/远端传输。

## 所有权

Host 服务里的 AgentApplication（桌面和其他客户端经协议调用，`DesktopAppService` 已退役）、HeadlessRunner → Runtime 的 ManagedRuns 适配 → AgentService → SessionRunManager → 租约中的 RunFactory。

AgentService 管理每会话唯一调度器；TaskLedger 拥有持久任务状态；默认 AgentLoop 仅执行一次 Run。ManagedRuns 将既有桌面/CLI 请求转换成共同操作，不缓存 Loop assembly。旧 RunController 和 AgentLoopService 已移除，Inbox 只供默认 Loop 的后台通知使用，不拥有生产排队任务。

Session 新建、恢复、fork 时打开存储与任务投影，实际执行时取得 Harness 租约并派生 Run scope。主 Run 在等待执行实例 `dispose()` 期间保留租约，随后写入终态，再尝试释放租约。若 dispose 抛错，已启动的 Run 按失败结算，仍尝试释放租约并阻断后续调度。见[调度器](../../../packages/core/agent-service/src/run-manager.ts)。

## 默认固定产物

`packages/core/runtime/scripts/build-default-harness.mjs` 用仓库已有 esbuild 生成可枚举 ESM 闭包，发布前校验产物和共享模块摘要。产物分两层：内核条目（Loop、上下文、工具运行时、沙箱、审批）共用一个代码分割闭包，发布为 `actspace.default-harness`；每个贡献工具的插件单独打成自包含的 `plugins/<entry>/plugin.js`，以自己的 pluginId 发布，替换一个工具插件不动内核产物。工具插件只经服务与内核交互，分开打包不会复制依赖模块身份的代码（`instanceof`、Symbol、WeakMap）。默认 Loop、Prompt、工具注册、执行 LLM、compaction 都由 Harness 提供。Host 保留 Session writer/codec/projection、配置和凭据解析、工具底层能力、Agent registry，以及用于标题等辅助操作的 LLM。

Host 提供共享投影服务，Todo 的投影条目和工具定义按[工具插件边界](agent-tool-plugin-boundaries.md)装配。Browser 连接由 Host 释放，单个 Harness 的清理只注销工具。子 Run 沿调用方作用域取得同一代的独立租约，创建自己的策略作用域，父权限上限、工作区和取消通过显式输入传入。子会话记录接纳、领取、Harness 身份和终态。

## 内容队列与实时配置

[TaskLedger](../../../packages/core/agent-service/src/task-ledger.ts) 保存内容、稳定的 taskId 和 submissionId、顺序及消费目标。普通任务的 `accept` 可同时保存 `configuration`。内置 Agent 启动时优先用已记录的模型选择，未指定时再查会话或 Agent 设置。续跑从原 Run 的配置恢复选择。记录的权限与当前上限取更严格者。外部引擎有自己的模型配置。

给当前 Run 的补充输入在安全点领取，影响后续请求的选择，不改写已经准备的请求。模式在 Run 内固定。同一 Session 的下一次 Run 可使用新模式。

插入、撤回及结束时未读归队都保留 taskId。已领取输入不能撤回或重放。取消和排序检查 revision。停止或失败可能暂停队列。提交入口允许 `resumeWhenIdle`、没有运行中 Run、没有已领取任务且队列无积压时，新消息可与恢复操作一起提交。有旧消息在等时仍需显式恢复。仅允许从失败恢复的入口遇到手动暂停会返回 `QUEUE_PAUSED`。`/compact` 使用同一调度槽，不创建 Loop Run。

### 后台任务唤醒（2026-10-22）

后台任务完成通知进入收件箱后，Host 可能提交一个唤醒任务 `{ "kind": "background-wake" }`（`isBackgroundWake`），规则见 [后台任务](../collaboration/agent-background-tasks.md)「唤醒」：

- 普通 `wake` 只检查已打开的调度器。服务未关闭且未排空、调度器空闲、无排队任务和运行中 Run、会话未暂停且有待领通知时，才尝试提交。运行中或维护时等待结算后的检查。
- 显式 `wakeSession` 可以通过正常恢复打开冷会话。队列为空时，`resumePaused` 允许恢复暂停，`resumeAfterFailure` 只允许恢复因失败而暂停的队列。连续唤醒失败计数达到 2 后暂停尝试，普通用户提交或显式恢复会重置计数。见[服务入口](../../../packages/core/agent-service/src/service.ts)。
- TaskLedger 领取唤醒任务不写 `user/message`；RunFactory 以 `runTurn({ wake: true })` 执行，Loop 第一步领取通知并在 claim 事件上标 `opensTurn`；什么都没领到就以 `completed` 结束、不调模型。
- 客户端队列、运行中用户块和会话标题都跳过唤醒任务；聊天里该回合以分隔行开头。回合中途领取的通知也有一行，留在该回合里领取的位置（live 事件 `inbox-claimed` 带 `notice` 与 `opensTurn: false`）。
- 子会话（`lineage.origin: "delegation"`）的 Run 由子智能体管理器持有：AgentService 不为它打开会话、不建任务调度器，`snapshot` 只读 Journal 投影；客户端收到带 `parentSessionId` 的 Run 事件时不刷新任务队列、不续跑队列。
- `background/task` 是 required codec 的 core 扩展事件，旧二进制不能继续写入含它的 Journal。

## 持久化与客户端

`plugin/actspace.agent-service/{task,run,queue}` 使用 required codec。每次成功提交后才发布新快照；flush 失败不会把内存 Journal 当成持久事实回复。Fork 按 sessionId 隔离调度记录。

客户端首次发送前保存稳定标识，结果不明时沿用标识；Host 同标识同内容返回已有任务，不同内容拒绝。附件准备结果与原始提交内容共同记录；不因回复失败删除可能被持久 Task 引用的附件。Desktop 的首次发送与排队接纳均使用 TaskReceipt；Headless 的 submit-and-wait 在接纳后等待同一任务完成。

客户端读取 Host 队列，负责草稿和展示，不再推进待发队列。`agent/tasks-updated` 使用 `@mode emit` 观察通知触发重新读取；通知不是持久屏障。Task 终态与 Loop live event 的时机不同：最终结果等待 Run 清理、租约归还完成后返回。领域插件通过 adapter 的 `DomainEvents` 扩展 Cordis 事件类型，adapter 不反向依赖具体领域包。

默认 Loop 在取消的终态与 checkpoint 成功后返回 `reason: aborted`，由 RunFactory 映射为 `cancelled` 并保留结构化结果；正常停止不发执行错误通知。落盘阻断或收尾 checkpoint 失败仍抛出异常，不能以取消成功掩盖。

持久化终态时区分 Host 退出导致的中断（`host-shutdown` → `interrupted`）与用户停止（`host-stop` → `cancelled`），包括 Run 工厂创建期间的退出。Space 分别通知「被打断」与「被用户停下」。只有符合下节条件的中断才可能自动续跑。

## 恢复与预算

Host 重启按[重启状态](../../../packages/core/agent-service/src/restart.ts)和任务账本恢复。只有未被用户停止且满足 `outcome === "interrupted" && attempt < 3` 的任务才可自动续跑。若原任务尚未领取，保留队列里的原任务。已经领取的任务通过带 `continuationOf` 的续跑任务衔接，并去重重启通知。保留用户主动暂停，达到中断上限不再自动续跑。

续跑不恢复旧 Loop 内存，也不重放工具副作用。没有任务事件的旧会话可继续读取。缺少必需 codec 的旧程序不能继续写入新 Journal。

执行预算从真正执行开始计时，审批等待区间只暂停一次；绝对 deadline 不暂停。开始前已过 deadline 的输入取消，不获取执行租约。主 Run 取消传到子 Run。内置 `general` 可在父模式和授权范围内写入，`explore` 只开放受限的读取与联络。二者都不能发起新审批，实际集合见[子智能体能力与权限](../collaboration/agent-subagent-runtime.md)。

执行器在进入 execute 后以 outcome 表达正常取消；抛出的异常即使发生于 AbortSignal 已触发之后，也不能被调度器改写为取消成功。ManagedRuns 的调用取消必须关联原 task/run；调用响应延迟时不得取会话当前 Run 作为取消目标。CLI ephemeral 仅保证不保存会话历史/任务 Journal，Host 独立保存 `harness/artifacts/` 固定代码及 `harness/state/` 选择记录；这两类数据不属于临时会话历史。

## Harness 选择与恢复

Runtime 组装 `HarnessControl` 的 Host 端口。主 Run、子 Run、手动压缩和能力查询经异步租约入口取得执行资源。调度队列与 Harness 的装配、版本记录分别管理。

Run 记录取得租约时的 `harnessId`、`generationId`、`revision`，跨重启的执行摘要放入 `run.configuration.harnessExecutionDigest`。原地替换可推进当前 revision，不改写已有 Run 的启动记录。

同一 ID 只有一个当前代。子 Run 单独取同代租约，已有租约阻止卸载。允许原地更新的工具在后续 Step 可见，运行中的 Loop 不切换。启动回退、阻断范围、重新挂载和版本复用见[分层规范](agent-spec-profile-bundle-patch-layering.md)第 10 节。工程师提交的修改经[自进化审批与上线流程](../自进化的方案设计/V4-02-自我改进-修改检查与上线.md)处理，普通任务失败不触发自动回退。

## 远端接入

桌面端通过协议使用独立 Host 的会话操作与任务调度。连接只拥有观察订阅；断开连接、释放当前会话观察或撤销设备不会把网络取消传播成 Run 取消。正常维护先停止接纳/领取，等待运行和后台资源结束，再关闭 Runtime；force 才请求取消。进程验证见[Host 指南](agent-host-guide.md)。

远端队列从持久任务的上传引用和 prepared artifact 恢复附件，不依赖本机原始路径或发送时的内存缓存。编辑回填时保留正文、附件和批注；重新提交通过同一 Session 的认证 artifact 读取并重新上传，沿用分块校验与稳定 submissionId 去重，不能复用其他 Host/Session 的附件。

远端待确认提交保留正文、submissionId 和上传标识；重试先匹配已接纳内容，再返回原任务，不能因文件后来变化重新生成另一条任务。当前会话快照包含任务/审批和当前输出页引用；完整输出落 Journal 后释放临时流缓存。

## 应用接纳与操作结果

Desktop 本地首发、忙碌补充和远端都通过 submitTask 返回持久 receipt；Host 快照/通知决定 UI 运行状态。相同 submissionId 重试不会新建第二次任务，明确拒绝保留草稿；执行失败发生在已接纳之后，不把该内容自动恢复为未发送草稿。

附件校验、读取或导入在本地 Task 接纳前失败时，IPC 明确返回 rejected 与原因，Composer 保留正文和附件，不自动重试；批量导入中途失败回收本次已导入的临时附件。正式 submitTask 调用之后若回执丢失，结果仍为 unknown，必须沿用 submissionId 核对；不能把这类异常也转换为明确拒绝。

Headless 的 submit-and-wait 返回通用 outcome/value，等待 Run settlement 和资源释放后才返回。默认 Loop 的 reason/steps 不属于应用出口前置条件；CLI 可选读取 value.finalText。

`/compact` 是持久 Task operation：占同一调度槽，pending 可取消，执行时不创建 Loop Run，不能作为普通提示发给模型。operation-finish 保存 compacted 或错误结果以支持观察；UI 首次加载历史不重复弹出旧操作通知。会话运行中不切换模式，下一条空闲输入可选择新模式。


## Provider-owned 子 Run 的观察边界（2026-10-18）

直接子智能体的 TaskLedger 由 Subagent lease 创建、完成和释放。接纳任务前通过 AgentService.registerExternalLedger 登记；Host snapshot 只能读取它的已确认状态，不能为这个 Session 再执行 TaskLedger.open/recover。外部持有期间，另一个调度入口必须返回 SESSION_BUSY。lease 释放时解除登记，Host 关闭仍先排空子执行，再释放 Harness；外部 Ledger 不转移给 SessionRunManager。

该约束防止 UI 或 RPC 的只读任务查询将正在运行的子任务误恢复成 interrupted。
