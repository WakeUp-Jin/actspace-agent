# @actspace/connections

全局插件 `actspace.connections` 管理配对、连接、手、服务器成员和单跳转发。启动时依赖方法注册表 `actspace.host.methods` 和配置 `actspace.host.connections`，后者提供程序版本、代次、设置和业务服务查询入口。设置服务的 `remote` 端口将连接清单和设备凭据引用放在同一版本提交。配对验证在写入队列之外进行。新增、移除和手的开关在提交后更新内存和通知。

- `registry.ts` 使用 HostClient 和 `actspace-host/2`。预检、认证及重连都使用启动入口提供的程序版本。重连后按新握手的能力调用，不重试已发的写操作。
- 服务握手携带本机 `serviceHostId`。接受方签发的设备编号同时是 `pairingId`。拨号方存好凭据后发 `peer.ready`，双方通过同一条 WebSocket 发送 `peer.request`。普通重连保持配对代次，吊销后停止重连。离线移除后重新配对时，接受方在签发新凭据的同一次写入中吊销旧代。
- `peers.ts` 按配对保存本机策略。`peers.policy` 离线可读，`peers.setPolicy` 要求设置版本。实例调用和借工具在拨号方默认关闭、接受方默认开启，权限上限初值均为 `default`。工具判断和执行各核对一次，关掉借用时撤掉清单，原调用仍可按原编号取消或取结果。反向请求不能自行打开开关。两向调用都要提交匹配的判断编号和决定，只有人工批准能带上对应的会话许可建议。
- `hand-directory.ts` 为两个方向维护工具清单，按配对代次路由。短标识从服务编号生成，改名或重连保持稳定。上线、离线和工具变化只更新目录。
- 配对前检查主机有观察和撤订能力。会话、主机和 Space 观察在开订前核对配对的撤订方法。等待快照时按上游主机、链路、订阅编号、代次和来源 epoch 分开暂存。同一链路最多 8 个订阅同时等待快照、答复或输出起点，其中会话最多 7 个。容量不足时先返回可重试的 `LIMIT_EXCEEDED`，不向上游开订。每个订阅独享 4096 条或 8 MiB 的暂存额度。转发按本地观察标记接收通知，名册和正在撤订的来源不占暂存额度。同步抛错和异步拒绝都触发退避，换链路后停止。
- `forward.ts` 为每个下游视图建立独立上游订阅。不同连接可用同一编号，撤订核对连接、目标、本地编号和代次。外层使用入口 epoch，保留来源 Host、来源 epoch 和原游标。快照和实时输出起点答复前，单个订阅最多暂存 4096 条或 8 MiB。输出游标跨会话时，已到起点版本的空页也表示补读结束。重同步复用来源最后的游标。撤订失败立即停发，在原连接上重试释放，换代后丢弃旧连接的记录。
- `forward-ownership.ts` 按下游连接分发名册、Space 列表和单个 Space 的变化。共用上游连接时，各端分别读取快照，最后一个监听者退出才撤掉对应的上游监听。语音、文件写入和上传进度也按发起连接隔离。
- `hand-spaces.ts` 核对成员地址及绑定，按配对代次维护默认实例当手的 Space 清单，交给 `hand-directory.ts`。来访工具通过 `PeerCalls` 核对配对代次、绑定、原调用和执行会话。来信按请求编号去重，发信先记入发件箱，在线时等待该绑定的发送结果，重连后补送未确认的信。
- `model-sources.ts` 只向界面返回模型选择和可用性。写入由目标服务的模型插件按目标版本完成，进度只回到发起连接。
- `peer-directory.ts` 按方向和开关订阅本机发布的全局实例。收到变化重取完整清单。每个实例独立提供模型和可运行状态，断线后保留显示信息。
- 只取连接服务时从 `@actspace/connections/service-keys` 引入 `CONNECTIONS`，避免把 SQLite 存储加载到只读投影的使用方。反向连接在线且只有调用权时，转发用户请求返回 `FORBIDDEN`。
- `CONNECTIONS.calls` 在 `calls.ts` 提供 `preflight`、`submit`、`cancel`、`change`、`ensure`、`status`、`address`、`get` 和 `page`。`calls.workDir(binding)` 返回执行方建会话时确定的工作目录，首次调用或发文件前为空。Space 用 `setMemberHandler` 接回程操作，用 `setDelivery` 分别投信和叫醒，均按原编号去重。
- `call-store.ts` 把调用、待发标记、收据和逐收件人进度写入服务根下的 `peer-calls.sqlite`，只轮询有待办的记录。限流和掉线保留输入。提交报错后先查原号，第三次提交报错后仍须确认对端查无记录才结算失败。
- 查询或取消连续三次收到普通服务错误后，按 2、4、8、16、30 秒退避，最长间隔 30 秒。期间仍可接收和确认真实结果。执行端查任务报错也保留原任务。取消后按实际用量结算，普通取消不投信或叫醒。
- `incoming.ts` 按绑定串行分会话、提交、查任务、取消、变更和改权限。切手保留执行中的任务。停用优先且不可逆。审批与设置成员权限共用版本序列。用请求号查原收据可恢复丢失的应答。决定、生效权限、版本、待补写的会话事件和同步任务在同一个 SQLite 事务提交。执行端重启时先补齐日志，再继续调用并同步权限。

- `setMemberPermission` 在首次建会话前按绑定递增预设版本，收紧时同一事务更新尚未发出的信件和摘要。已经尝试提交但没收到确认时先按原号查询，无法确认就报错。已有会话使用执行端版本，`memberPermission` 返回预设版本与执行端版本之和，面板跨越首次建会话时也能识别迟到的修改。

运行 `pnpm --filter @actspace/connections test`。测试使用临时目录和内存上游。
构建后运行 `node --test --test-name-pattern='two process forwarding' scripts/test/service-domains.test.mjs`，在两个独立服务进程上验证同号订阅、输出起点、撤订和重连。
构建后运行 `node --test scripts/test/peer-transport.test.mjs scripts/test/peer-calls.test.mjs scripts/test/v2-call-execution.test.mjs`。测试在回环上建立两端，覆盖配对、权限、发件箱、重启和续跑。
