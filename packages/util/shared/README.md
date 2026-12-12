# @actspace/shared

跨进程协议、会话投影、桌面桥和公共数据类型。包不依赖应用和插件。服务插件从 `@actspace/shared/host-protocol` 引用协议，桌面从 `@actspace/shared/desktop-bridge` 引用桥。会话日志事件和任务从 `@actspace/shared/runtime-v2` 引用。

## V1 契约入口

| 需要查什么 | 唯一登记处 | 用法 |
| --- | --- | --- |
| 渲染进程的成员、通道和输入输出 | [desktopBridgeContract](src/desktop-bridge/contract.ts) | 29 组，201 个调用、19 个事件、4 个单向发送、2 个本地成员 |
| 每个成员的去向 | [desktopBridgeRoutes](src/desktop-bridge/routes.ts) | 以 `领域.成员` 索引，`DesktopBridgeRouteMap` 检查漏项、错名和目标 |
| 协议方法、参数、结果和登记策略 | [HOST_METHOD_SPECS](src/host-protocol/index.ts) | `HostMethod`、`HostParams<M>`、`HostResult<M>`、`HostCall<M>`、`HostMethodRegistration<M, Context>` |
| 启动、恢复、锁、设备 | [control.ts](src/host-protocol/control.ts) | `HostHelloParams`、`HostHello`、`HostRecoveryStatus`、`DesktopHostStart` 和 `DesktopHostStartupResult` |
| 订阅和转发 | [events.ts](src/host-protocol/events.ts) | `HostObservation<T>`、`HostNotification`、`HostForwardedEnvelope` |
| 设置分工和版本 | [settings.ts](src/host-protocol/settings.ts) | `SETTINGS_OWNERS`、`ServiceSettingsUpdate`、`ClientSettingsUpdate`、`SettingsSaveResults` |
| 会话、附件和音频 | [session.ts](src/host-protocol/session.ts)、[transfer.ts](src/host-protocol/transfer.ts) | 创建、分叉、更新、任务、路径、分块和播放回执 |

### 怎么读转发表

- `host` 走同名方法。无参传空对象，标量放进方法定义的 `field`，例如 `agents.get` 用 `agentId`，`spaces.watchList` 用 `enabled`。对象直接用。配置写额外带上 `expectedRevision`。
- `adapter` 由主进程翻译输入输出。`split` 还含客户端动作 `client`。两者的 `methods` 列出可用的依赖，按具体场景选择。涉及远端时，本机入口用 `hosts.call` 转发一次。
- `electron`、`preload` 分别由设备本地和预加载层处理。`hostEvent` 用 `host.observe`，`sessionEvent` 用 `sessions.observe`。渲染进程继续用原来的事件名。
- `app.getBootstrapState` 合并握手、恢复状态和桌面启动参数。原生目录选择、预览、访达、编辑器、剪贴板和音频播放在客户端。只对同机服务启用系统打开和显示路径。选择工作区时仅在需要登记时调用 `workspaces.register`。

### 插件登记和控制

`HOST_METHODS` 从方法定义推导。`isHostMethod` 和 `parseHostRequest` 只校验词表和 JSON-RPC 外壳。全局插件按方法名唯一登记，提供参数校验、接口版本、调用方、能力、策略和处理函数。只公布已装好的能力。能力名等于方法名。没有处理器或缺少所需会话插件时返回 `MISSING_CAPABILITY`。会话作用域默认取 `sessionId`，侧边对话按 `sessionField` 取 `parentSessionId`。持有相应组合到调用结束。`command` 按操作判断读写，`forward` 还要检查目标方法。

握手双方报 `actspace-host/2`、程序版本和实际能力版本表。服务还报身份、启动代次、状态和限制。桌面子进程只经 Node IPC 收启动令牌，监听成功报告回环地址、端口、锁身份和状态。桌面握手后走 `auth.local`。配对和续连仍用 `auth.pair` 和 `auth.resume`。设备和外部监听用 `devices.*` 及 `settings.getListener/updateListener`。

业务插件启动失败时，最小组合仍提供身份验证、插件清单和 `recovery.status`。按失败信息和配置版本调用 `recovery.disable` 停用指定插件或包，或者调用 `recovery.rollback` 回到上次成功的组合。两者返回更新后的状态。用本次 `epoch` 请求 `host.restart` 或正常退出 `host.shutdown`。旧持有者替换仅走本地 HostAdmin 的 `HostReplacementRequest`，逐项核对锁身份和桌面管道状态。

### 订阅、转发和数据

1. `HostForwardParams<M>` 绑定 `hostId`、目标方法和具名参数。`HostResult<"hosts.call", P>` 根据实际参数 P 推导目标结果。用 `isHostForwardMethod` 拒绝递归转发、认证、连接管理和内部回调。
2. 每条订阅按连接、入口订阅编号和代次独立管理。入口快照、增量及内层转发事件的 `epoch` 都用客户端握手值。只有 `sourceHostId`、`sourceEpoch` 相同，才能比较原始 `cursor`，允许跳号。直连时来源就是入口。转发撤订同时带上代次。旧的 `HostEvent` 仅表示解析前输入，发布使用 `HostNotification`。
3. `sessions.setObserved` 按集合差逐条订阅和撤订。先缓冲增量，再发快照和 `sessions.output` 分页基线，随后放行新增量。任一段重连后换代，丢掉旧代的快照和增量。溢出只让对应订阅重新同步。客户端生成渲染序号，桌面每 33 毫秒合并文字。审批在快照和 `approvals` 里，工具进度走 `live` 下的 `tool-progress`。
4. 输入框导入图片先在本地预览，有会话编号后用 `uploads.*` 上传。普通上传单文件最多 20 MiB。会话图片的 `artifactPath` 是制品编号，最多 25 MiB，走 `artifacts.describe/read`，每块最多 256 KiB。大 JSON 响应用 `payloads.read`。
5. 试听和普通朗读共用队列。服务合成，`previewSpeech` 返回队列状态。仅向所属连接发送 `speechReady`，客户端按编号、偏移和长度调用 `englishLearning.readSpeech`，核对分块与整段摘要后播放。用 `finishSpeech` 回报播放、停止或失败。停止同时终止本地播放和服务队列。完成、过期或断连时释放音频。

### 设置、名册和模型

- `SETTINGS_OWNERS` 逐字段覆盖 SettingsV4。英语学习只把上次选择留在设备，运行目标由服务管理。主题、强调色、缩放在 V4 外，归客户端。旧桌面设置视图的快捷键也由客户端补入。
- 服务和客户端各用自己的版本。服务配置写从 `settings.getV4` 读取版本，只交改动字段。过期后重读再改。涉及两边时分别保留保存结果，主进程合并桌面视图。模型、订阅和连接也遵守版本检查。已存密钥不回传。
- `agents.list` 的 `published` 只取本服务可公布的全局实例。桌面在列表、watch 初值和 `agentsChanged` 中滤掉默认记录。普通会话不指定 Agent 时用默认实例。模型选择走 `tasks.command` 的 `configure`，省略模型表示保持，传 null 表示清除。解析后用 `session/model-set` 单独记录选择，快照用 `modelSelection` 投影。
- 桌面 `hosts.setModel` 交给入口的 `modelConnections.applyRemote`。插件从本机连接取密钥或使用新输入，按目标服务的配置版本调用目标的模型连接方法，热更新只报告 `write` 阶段。协议中没有 `host.setModel`。

## 检查

从仓库根目录运行 `pnpm --filter @actspace/shared typecheck`、`pnpm --filter @actspace/shared test`、`pnpm check:ipc-channels`。类型检查包含 [编译期契约用例](contract-tests/host-protocol.types.ts)，这些用例不进发布产物。[运行时断言](src/test/service-boundary.test.ts) 核对键集合、路由目标、通道、作用域、版本、设置归属和传输限制。
