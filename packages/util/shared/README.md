# @actspace/shared

跨进程协议、会话投影、桌面桥和公共数据类型。包不依赖应用和插件。服务插件从 `@actspace/shared/host-protocol` 引用协议，桌面从 `@actspace/shared/desktop-bridge` 引用桥。会话日志事件和任务从 `@actspace/shared/runtime-v2` 引用。

## 服务间借用工具

`hand.evaluate` 绑定调用编号。放行或询问返回 `evaluationId`、`digest`、`expiresAt` 和脱敏参数。`hand.call` 提交编号及 `unneeded`、`manual` 或 `auto` 决定，返回执行结果或新的 `recheck`。断线用 `hand.result` 查原号。`hand.readOutput` 按调用方会话和输出编号分段读取。参见[手协议](src/host-protocol/hand.ts)。

调用日志保留 `remote_hand`，只有 `call` 带 `server` 和 `tool`。结果的 `origin` 提供解析后的服务编号与名字。借用 Bash 的待答审批示例为 `{ toolName: "remote_hand", origin: { serverId: "host-2", serverName: "EV2", tool: "bash" }, handCommand: "pwd", handIntent: "确认工作目录" }`（仅列相关字段）。仅借用 Bash 的 `ask` 使用这两个可选展示字段。出借方先脱敏，再将命令和目的分别限制在 4,096 和 512 个 UTF-16 单元内，含截断标记。人工和自动审批看到相同的值，日志不新增这两个字段。

桌面的实时事件 `tool_approval_required` 可带 `origin` 和 `preview`。借手来源与按会话读取待答列表时的 `origin` 相同，预览与 `recovery.preview` 取自同一份展示数据。这两个字段只用于界面展示，不进入模型或会话日志。

## 会话历史代次

`HostSessionSnapshot.historyGeneration` 是必填的非负安全整数。同一来源服务、同一会话的历史从 0 开始，每次编辑重发成功重写时加一。追加、改名、观察重连和服务重启保持原值。只拼接同代页面。收到更新的代次时，旧代次的全部查询页和迟到响应都失效。

`TaskRewind` 使用编辑器打开时的 `expectedHistoryGeneration` 和 `expectedThroughSeq`。未传代次的旧请求只适用于从未回退的历史。`TaskSnapshot.historyGeneration` 在第 0 代可省略。桌面端和 Web 端先比较任务快照代次，再比较同代的 `revision`。

| Host 返回 | 代次位置 |
| --- | --- |
| `sessions.page`（`HostSessionPage`）、`sessions.tool` | `snapshot.historyGeneration` |
| `sessions.observe` | `snapshot.observation.snapshot.historyGeneration` |
| `sessions.create`、`sessions.fork`、`sessions.update` | `historyGeneration` |
| `sessions.openSideChat` | `session.snapshot.historyGeneration` |

桌面 `sessions.get`、`getPage`、`getProjectionSnapshot`、`getObservation` 从 `sessions.page` 取数，保留 `snapshot.historyGeneration`。参见[比较样例](contract-tests/session-history.ts)、[契约断言](contract-tests/host-protocol.types.ts)和[运行时校验](src/test/session-history.test.ts)。

## 契约入口

| 需要查什么 | 唯一登记处 | 用法 |
| --- | --- | --- |
| 渲染进程的成员、通道和输入输出 | [desktopBridgeContract](src/desktop-bridge/contract.ts) | 29 组，206 个调用、20 个事件、4 个单向发送、2 个本地成员 |
| 每个成员的去向 | [desktopBridgeRoutes](src/desktop-bridge/routes.ts) | 以 `领域.成员` 索引，`DesktopBridgeRouteMap` 检查漏项、错名和目标 |
| 协议方法、参数、结果和登记策略 | [HOST_METHOD_SPECS](src/host-protocol/index.ts) | `HostMethod`、`HostParams<M>`、`HostResult<M>`、`HostCall<M>`、`HostMethodRegistration<M, Context>` |
| 启动、恢复、锁、设备 | [control.ts](src/host-protocol/control.ts) | `HostHelloParams`、`HostHello`、`HostRecoveryStatus`、`DesktopHostStart` 和 `DesktopHostStartupResult` |
| 订阅和转发 | [events.ts](src/host-protocol/events.ts) | `HostObservation<T>`、`HostNotification`、`HostForwardedEnvelope` |
| 设置分工和版本 | [settings.ts](src/host-protocol/settings.ts) | `SETTINGS_OWNERS`、`ServiceSettingsUpdate`、`ClientSettingsUpdate`、`SettingsSaveResults` |
| 会话、附件和音频 | [session.ts](src/host-protocol/session.ts)、[transfer.ts](src/host-protocol/transfer.ts) | 创建、分叉、更新、任务、路径、分块和播放回执 |

### 怎么读转发表

- `host` 走同名方法。无参传空对象，标量放进方法定义的 `field`，例如 `agents.get` 用 `agentId`，`spaces.watchList` 用 `enabled`。对象直接用。配置写额外带上 `expectedRevision`。
- `adapter` 由主进程翻译输入输出。`split` 还含客户端动作 `client`。两者的 `methods` 列出可用的依赖，按具体场景选择。涉及远端时，主进程在协议请求顶层指定 `targetHostId`，入口只转一次。
- `electron`、`preload` 分别由设备本地和预加载层处理。`hostEvent` 用 `host.observe`，`sessionEvent` 用 `sessions.observe`。渲染进程继续用原来的事件名。
- `app.getBootstrapState` 合并握手、恢复状态和桌面启动参数。原生目录选择、预览、访达、编辑器、剪贴板和音频播放在客户端。只对同机服务启用系统打开和显示路径。选择工作区时仅在需要登记时调用 `workspaces.register`。

### 插件登记和控制

`sessions.getSubagents` 只调用一次 `sessions.panel`。子 Agent 面板的 `childFacts` 可选，按子会话 ID 索引，含可用的 `model`、累计 `totalTokens` 和运行时的 `activity`。缺少用量与用量为零含义不同。字段存在时可用 `isSessionChildFacts` 校验。Codex、Claude Code、普通及分叉会话共用此结构，无须逐个读取会话页。

`HOST_METHODS` 从方法定义推导。`isHostMethod` 和 `parseHostRequest` 只校验词表和 JSON-RPC 外壳。全局插件按方法名唯一登记，提供参数校验、接口版本、调用方、能力、策略和处理函数。只公布已装好的能力。能力名等于方法名。没有处理器或缺少所需会话插件时返回 `MISSING_CAPABILITY`。会话作用域默认取 `sessionId`，侧边对话按 `sessionField` 取 `parentSessionId`。持有相应组合到调用结束。`command` 按操作判断读写，转发还要检查目标方法。

握手双方报 `actspace-host/2`、程序版本和实际能力版本表。服务还报身份、启动代次、状态和限制。桌面子进程只经 Node IPC 收启动令牌，监听成功报告回环地址、端口、锁身份和状态。桌面握手后走 `auth.local`。配对和续连仍用 `auth.pair` 和 `auth.resume`。设备和外部监听用 `devices.*` 及 `settings.getListener/updateListener`。

业务插件启动失败时，最小组合仍提供身份验证、插件清单和 `recovery.status`。按失败信息和配置版本调用 `recovery.disable` 停用指定插件或包，或者调用 `recovery.rollback` 回到上次成功的组合。两者返回更新后的状态。用本次 `epoch` 请求 `host.restart` 或正常退出 `host.shutdown`。旧持有者替换仅走本地 HostAdmin 的 `HostReplacementRequest`，逐项核对锁身份和桌面管道状态。

### 服务之间的调用

- [calls.ts](src/host-protocol/calls.ts) 定义 `InstanceAddress`、`PublishedInstance`、`MemberBinding`、`MemberStatusSnapshot`、`ServiceCall`、`CallRecord`、`CallReceipt`、`CallExecutor`、成员操作、权限与审批收据。成员和托盘可直接参照[类型检查样例](contract-tests/service-calls.ts)。
- 配对代次与重拨代次分开。服务用 `peer.ready` 和 `peer.request`，操作按 `isPeerRequest` 校验。直连用户用 `peers.policy` 和 `peers.setPolicy` 管理本端开关及上限。
- 远程成员只用 `address.sessionId` 定位执行会话，未创建时省略该字段。本机会话字段是空字符串。审批的请求决定与生效模式分别读 `decision`、`permissionMode`，只采用更新的 `version`。普通审批的协议回执为 `null`。
- `OUTBOX_ITEM_BYTES` 是序列化 JSON 的 768 KiB 上限。`FINAL_REPLY_BYTES` 是最终回复 UTF-8 的 64 KiB 上限。

### 订阅、转发和数据

1. `HostForwardParams<M>` 绑定 `hostId`、目标方法和具名参数。`HostForwardResult<P>` 根据实际参数 P 推导目标结果。入口向目标发送同一个方法，带 `forwarded: true`，不能再指定目标。用 `isHostForwardMethod` 拒绝递归转发、认证、连接管理和内部回调。
2. 每条订阅按连接、入口订阅编号和代次独立管理。入口快照、增量及内层转发事件的 `epoch` 都用客户端握手值。只有 `sourceHostId`、`sourceEpoch` 相同，才能比较原始 `cursor`，允许跳号。直连时来源就是入口。转发撤订同时带上代次。传输层解析前用 `unknown`。校验通过后，`HostEvent` 和 `HostNotification` 都要求完整来源、代次和类型化载荷。
3. `sessions.setObserved` 按观察集合的差逐条订阅和撤订，同次上报需要流式正文的可见会话。观察快照带 `canPauseOutput` 时，后台可调用 `sessions.pauseOutput` 暂停指定订阅代次、本轮自己的文字，状态照常下发。错过正文的会话恢复可见时重新取得运行底稿。先缓冲增量，再发快照和 `sessions.output` 分页基线，随后放行新增量。任一段重连后换代，丢掉旧代的快照和增量。溢出只让对应订阅重新同步。客户端生成渲染序号，桌面每 33 毫秒合并文字。审批在快照和 `approvals` 里，工具进度走 `live` 下的 `tool-progress`。
4. 输入框导入图片先在本地预览，有会话编号后用 `uploads.*` 上传。普通上传单文件最多 20 MiB。会话图片的 `artifactPath` 是制品编号，最多 25 MiB，走 `artifacts.describe/read`，每块最多 256 KiB。大 JSON 响应用 `payloads.read`。
5. 试听和普通朗读共用队列。服务合成，`previewSpeech` 返回队列状态。仅向所属连接发送 `speechReady`，客户端按编号、偏移和长度调用 `englishLearning.readSpeech`，核对分块与整段摘要后播放。用 `finishSpeech` 回报播放、停止或失败。停止同时终止本地播放和服务队列。完成、过期或断连时释放音频。

### 设置、名册和模型

- `SETTINGS_OWNERS` 逐字段覆盖 SettingsV4。英语学习只把上次选择留在设备，运行目标由服务管理。主题、强调色、缩放在 V4 外，归客户端。旧桌面设置视图的快捷键也由客户端补入。
- 服务和客户端各用自己的版本。服务配置写从 `settings.getV4` 读取版本，只交改动字段。过期后重读再改。涉及两边时分别保留保存结果，主进程合并桌面视图。模型、订阅和连接也遵守版本检查。已存密钥不回传。
- `agents.list` 的 `published` 只取本服务可公布的全局实例。桌面在列表、watch 初值和 `agentsChanged` 中滤掉默认记录。普通会话不指定 Agent 时用默认实例。模型选择走 `tasks.command` 的 `configure`，省略模型表示保持，传 null 表示清除。解析后用 `session/model-set` 单独记录选择，快照用 `modelSelection` 投影。
- 桌面 `hosts.setModel` 交给入口的 `modelConnections.applyRemote`。插件从本机连接取密钥或使用新输入，按目标服务的配置版本调用目标的模型连接方法，热更新只报告 `write` 阶段。协议中没有 `host.setModel`。

## 第二轮接入细节

### 调用、回执和恢复

- 桌面 IPC 的 `hosts.call` 用 `HostCallHandler<Context>` 按输入推导结果。Host 协议方法表中已去掉这一层包装。生成的 `DesktopPreloadBridge` 按目标推导，`DesktopBridge` 保留渲染进程可注入局部 mock 的视图。只在请求 `host.describe` 时允许目录投影。线上顶层空回执统一为 JSON 的 null，主进程负责转换成原桥的 void。旧手的动态参数、结果、详情和渲染属性只传 JSON 值。
- V1 的 `app.relaunch` 仅由插件重启按钮使用，调用 `host.restart` 再重连。安装更新需要的应用重启由 Electron 更新流程负责。
- `app.getLocalServiceNotice` 和 `events.localServiceNoticeChanged` 在 Electron 内部同步断线状态。`app.retryLocalService` 仅在自动重连停止、旧进程已退出或可以重新连接时生效。它复用原启动租约和重试上限，保留当前渲染窗口与草稿。
- `sessions.liveOutput` 先取现有观察快照的 `output.runId` 和 `revision`。冷启动临时调用 `sessions.observe`，没有输出返回 null，有输出用 `sessions.output` 读到基线。无论读完、失败还是取消，均只撤本次创建的临时订阅。
- 编辑旧消息且附件没有本地路径时，按原来源和会话调用 `artifacts.describe/read`，核对字节和摘要后走目标会话的 `uploads.*`，最终仍用 `uploadIds` 提交。

### 右键菜单和大文件

- 普通工作区文件用 `workspaces.resolvePath`、`workspaces.statFile` 取受控路径和大小。复制文本限 `HOST_LIMITS.copyTextBytes`（2 MiB），点复制再调 `workspaces.readTextChunk`。服务按每次读取重验根路径、私有目录排除、普通文件、大小、非二进制和范围，每块至多 256 KiB。客户端核对分块摘要，合并字节后按 UTF-8 解码。
- 会话图片按会话和制品编号读取。只有同机认证的客户端能用 `artifacts.resolvePath` 取得校验后的原件路径供系统打开、复制路径或定位。禁止转发。复制图像本身走制品分块。
- Markdown 写回只有 `workspaces.writeMarkdownFile` 提交。短请求传 `content`。若序列化帧超过限制，先用 `workspaces.beginMarkdownWrite` 绑定连接、目标、UTF-8 总字节和整篇 SHA-256，取得 `writeId` 和起始偏移。用 `workspaces.writeMarkdownChunk` 顺序发送不超过 256 KiB 的原始字节，附 base64 内容、字节偏移和块摘要。每次应答给出下次偏移。最后提交同一目标与 `writeId`，省略 `content`。服务校验归属、完整性和目标后原子写回。失败或取消时调用 `workspaces.abortMarkdownWrite`，过期和断连也须释放。此流程无需会话。

### 实例和成员面板

- 服务默认实例 `DEFAULT_AGENT_ID` 是 `agt_main`，用官方 `main` 组合。名册存储不持久化 `runnable`。协议列表、单条、详情、watch 初值和名册推送里的记录必须实时提供该值。无模型也列出，明确标为不可运行。删除预览的 `busySessionIds` 包含运行中、排队和待续会话，任一非空都拒绝删除。引擎检测独立返回安装可用性、可否运行、可用成员工具名和审批支持。
- 本机和远程成员都由所属 Space 接收 `spaces.sendMember`、`spaces.stopMember` 和 `spaces.setMemberPermission`。成功时分别返回原调用号、停止的调用号列表、生效权限和版本。入参中的 `agentId` 取自成员记录。见[类型样例](contract-tests/service-calls.ts)。
- `spaces.markViewed({spaceId, viewId})` 的 `viewId` 对远程成员取 `binding.memberId`，对本机成员和协调者取会话号。加入前，`MemberCapabilities.userForwarding` 与 `output` 同时成立才能查看过程，与 `approvals` 同时成立才能答审批。
- 来访会话由执行方按绑定建立。`MemberEnsureReceipt`、`CallReceipt` 的 `workDir` 供展示，地址只含服务、实例和可选会话号。成员回程和文件交付走 [MemberOperation](src/host-protocol/calls.ts)，文件用同一交付编号查询结果。

## 工具展示

服务端和桌面主进程通过 `@actspace/shared/runtime-v2` 共用[工具脱敏和命令预览](src/runtime-v2/tool-redaction.ts)。这里只处理展示值。借手命令先脱敏再截断，桌面无需加载工具执行内核。

## 检查

从仓库根目录运行 `pnpm --filter @actspace/shared typecheck`、`pnpm --filter @actspace/shared test`、`pnpm check:ipc-channels`。类型检查包含 [编译期契约用例](contract-tests/host-protocol.types.ts)，这些用例不进发布产物。[运行时断言](src/test/service-boundary.test.ts) 核对键集合、路由目标、通道、作用域、版本、设置归属和传输限制。
