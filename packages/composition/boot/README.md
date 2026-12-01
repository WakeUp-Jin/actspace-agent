# Boot 与 Harness 组合生命周期

现有 boot/config 入口继续负责默认应用启动。Harness 模块已作为独立导出能力接入 Runtime 的启动链路，并由 Harness Control 和启动器复用；Desktop、Headless 和真实 Run 仍通过各自的 Runtime/Host 入口消费，不由本包直接持有产品运行状态。

## 装配与选择

`mountHarness(parent, { composition, artifacts, sharedServices })` 消费现有 ResolvedComposition，捕获请求快照，重新验证固定产物、manifest/条目及 Host 能力，然后先检查全部 codec 再导入 behavior，最后建立组合 scope 和隔离 Loader 树。codec 必须满足声明、owner、唯一性及基本运行契约；纯 codec 无副作用仍是插件编写约定。

`HarnessGenerations` 管理组合引用，不持有任务队列或业务运行状态。运行期间 `main` 只有一代：

1. `prepare(harnessId, expectedRevision, request)` 完成装配，尚不影响当前选择；`restore(candidate, revision)` 在接纳任何租约之前把它设为当前，用于启动。装配失败时丢弃，用 `discard`。
2. `replaceInPlace(harnessId, expectedRevision, request)` 让当前这一代原地更新（挂载的 `update`）：代的 id 不变，持有中的租约看到变了的条目，版本号加一，并通知统计的观察口。`expectedRevision` 必须是当前版本号；失败时这一代保持原来的条目和摘要。
3. `acquire(harnessId)` 同步捕获当前实例并增加引用，返回子 scope、绑定 context、服务查询和幂等 release。
4. `users(harnessId)` 是当前这一代的租约数；最后一个租约 release 时同步调用 `onIdle(harnessId)`，`HarnessControl` 靠它在空闲时做替换。`running(harnessId)` 给出当前挂载请求（条目表），只读。
5. `close()` 停止接纳，处理准备中的候选，等待持有者主动 release，然后清理；不取消任务。调用方必须先结束任务、归还租约，再等待 manager.close，最后关闭 Host root。

generationId 表示实例，executionDigest 包含组合描述摘要、产物身份及共享服务；revision 表示一次选择提交，每次原地替换加一。

清理失败不回滚选择。release/close 返回清理错误，inspect 保留 cleanup-failed 诊断；不自动重试可能有副作用的 disposer。prepare 错误以 PREPARE_FAILED 包装并保留 cause；其余操作区分 CLOSED、NO_CURRENT、BASELINE_CONFLICT 和 INVALID_CANDIDATE。

## 消费边界

租约应在真实 Run 实际开始时获取，在 finally 中释放。P2 将接入这个规则，本阶段测试仅模拟持有者。不能在同一 Run 中改绑，也不能把组合固定到整个 Session。lease.scope 供注册和子 scope 使用，lease.context 供 scoped 事件使用；具体服务仍是组合级实例，需要调用方传递 Run scope。释放后不得保留服务对象继续调用。

插件可变状态属于 apply/fiber，模块全局变量跨相同产物实例共享。候选准备可能调用已批准的 Host 能力，插件不得借 prepare 修改全局策略或产生真实用户工具副作用；进程内 API 不提供安全沙箱。

选择的持久化在 `harness-control`（版本日志），启动级别和回退在本包的启动器（`launcher.ts`、`approved-state.ts`）。本包不做磁盘 GC、RPC 或权限审批。Profile/Bundle/Patch 描述仍由 composition 负责。
