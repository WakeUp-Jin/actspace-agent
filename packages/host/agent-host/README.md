# @actspace/agent-host

Windows x64 便携包的文件搜索使用 `resources/app/service/bin/rg.exe`。Host 按 CLI 入口定位该文件，配置 `ACTSPACE_RG_PATH` 时优先使用指定路径。Linux npm 安装仍从平台依赖定位，未随包提供的开发环境可用 PATH 上的 `rg`。

`actspace-host/2` 服务由桌面子进程、手动命令或 systemd 启动。HostAdmin 用规范化目录、启动方式、PID、启动时间和随机持有号核对所有权。认证和恢复先于业务树装配，业务启动失败且清理完成时只保留最小组合。若启动和清理都失败，服务保留目录锁并终止启动，不尝试下一个组合。桌面 IPC 断开时中止启动或关闭服务，逆序清理。独立服务器停止时等待活跃轮次排空。只有所有清理成功才主动交还目录锁。清理超时或失败时保留锁，下一位写者须确认原进程已经退出。

Windows x64 的桌面服务优先使用启动器指定的沙箱路径。直接运行解压包 `resources/app/service` 中的 Host 或 CLI 时，从同一包的 `resources/app/sandbox-components` 定位原生组件。源码开发沿用仓库的 `dist/sandbox-components`，不从工作目录或 PATH 寻找沙箱。Host 用已定位的随包 Python 填充沙箱端口的 `resources.pythonShim`。AppContainer 只从这个入口准备临时副本，命令传入的环境变量不能指定复制源。

桌面父进程核对目录和进程用的 `acquireDesktopLauncher`、`readHostOwner` 和 `verifyHostOwner` 在 [`@actspace/host-lock`](../host-lock/README.md) 里，`HostAdmin` 也从那里取。桌面主进程不加载本包。

`HostAdmin.open()` 拿管理租约之前有两件事在 Windows 上各要启动一次 Windows PowerShell 5.1：检查 `host-admin/` 的权限（`windows-admin-directory.ts`），查本进程的启动时间（租约要用）。两件事同时开始，都不同步等待，就绪只晚一次 PowerShell 的时间。`scripts/test/platform.test.mjs` 在三个平台上核对 Host 就绪之前没有同步启动的子进程，在 Windows 上核对这两次是同时跑的，并且就绪之前启动的每个子进程都对得上号。

`host status`、`host pair`、`host stop` 这些管理命令，和桌面端启动时的替换请求，都写成 `host-admin/<编号>.request.json`。Host 监听这个目录，请求文件一出现就处理。文件系统不报告变化时（有些网络盘和容器挂载），每秒一次的定时检查兜底，命令最多晚一秒被看到。队列空着时，一次检查只列一次目录；写锁等到有命令要处理时再核对，丢了锁的 Host 不回答任何命令。

会话插件和侧聊插件在返回会话快照前校验 `historyGeneration`。分页和初次观察使用同一个投影来源，翻到重写位置之前也能读到当前历史代次。字段位置见 [共享契约](../../util/shared/README.md#会话历史代次)。

`tasks.submit` 接受编辑时记录的日志位置和历史代次。已接纳的同一提交先返回原回执。新编辑若代次过期或序号越界，在导入上传件前返回 `REWIND_CONFLICT`，最终由应用层在占住会话后复核。

启动检查通过后，服务在受保护的装配阶段加载业务端口。业务启动失败时，恢复组合通过离线检查器提供只读的 `plugins.getBundles`。正常启用插件包会清除对应的恢复停用记录。

握手报告程序版本、已登记的方法版本、epoch 和状态。桌面回环端口只接受本机临时令牌，对外监听使用设备配对，两者共享服务身份。模型和密钥由 [设置插件](../../settings/settings/README.md) 保存。

服务拨入时声明自己的 `serviceHostId`，接受方在设备表中保存并在重连时核对。设备号标识这代配对。`peer.ready` 后，接受方用同一条 WebSocket 定向发送反向请求。超时、断开和应答只结算一次。反向请求按共享方法表检查。服务调用和借工具分别受每代配对的开关约束。已绑定的来访成员会话只能通过所属 Space 写入，用户审批仍由会话所在服务处理。

来访成员的 `approvals.decide` 只受理此绑定当前任务的待答请求。相同答复重试拿到原收据，冲突答复失败。会话许可只接受当次提供的建议。选择完全访问时按配对上限收紧，收据同时给出选择和生效权限。授权结果写入会话后才放行工具。

Deployment and operation are described in the
[Host guide](../../../docs/design-docs/agent-plugin-runtime/agent-host-guide.md).

服务从设置插件取得 `default`、`utility`、`auto-review` 三条路由。图像检查通过默认路由取当前模型。切换配置后，新请求用新绑定，已准备的请求保留原选择。启动时先等 Space 就绪，再由 `agentRuntime.recoverSessions()` 恢复会话。

每次搜索或读取网页时，Host 按当前设置提供所需的凭据。关闭「允许联网搜索」后，Chat、Plan 和 Agent 都停止发起新的搜索，包括深度搜索。普通搜索的 DeepSeek 来源需显式启用，其他来源保留已有默认值并遵守各自的开关。深度搜索和使用 DeepSeek 抓取网页各自需要单独启用，网页读取独立于联网搜索。

服务描述与管理状态按可用的默认聊天模型报告角色。创建会话和提交任务共用 `agent-admission.ts`。指定实例可以使用独立绑定，外部引擎始终检查可用性。

## Space 成员文件

`member-tools.ts` 提供 `actspace.host.space-remote`。Space 服务就绪后接入当前配对的请求通道。成员发送文件时，只有这次调用主动提供的工作区快照允许分块读取。协调 Agent 发送文件时，按交付编号关联暂存上传、断点和落盘收据。摘要校验成功后，`received.ts` 把文件放到实际执行会话的 `actspace-received/<Space 名>/`。丢确认时用同一编号查收据。成员文件与用户设备的附件接口分别鉴权。

收件端排他创建暂存文件，记录设备号、文件号和创建时间。写完并同步后，每次用硬链接占用目标名前都先保存文件身份和候选路径。若进程在放置与记录收据之间中止，按原编号查询或重送会核验成品身份、大小和摘要，补记收据。即使暂存名消失或被占用，也能认回成品。只清理身份相符的暂存文件。无法确定是否已经放置时保留现场并返回 `CONFLICT`。

## 协议登记和会话组合

普通会话列表过滤工程师运行记录。客户端可以查看工程师轨迹，不能向原会话提交任务、修改模式或从内部运行目录分叉。停止、审批和撤销授权仍可用。旧版残留在该目录的普通分叉允许整理及归档，见[打开轨迹](../../../docs/design-docs/自进化的方案设计/V2-03-Harness自进化页与接口.md#42-打开轨迹)。

`sessions.browse` 的非空搜索交给会话索引处理，缺少查询端口时返回 `MISSING_CAPABILITY`。普通浏览可从会话摘要分组。列表、普通浏览和全文搜索都隐藏内部手会话。

Host 在最小组合中登记认证、控制和恢复方法。业务树启动成功后，`createHostRpc` 装配全局协议插件。`HostRpc` 负责分发。业务插件通过 `actspace.host.methods` 向当前服务的 `HostMethodRegistry` 登记方法和版本，卸载时撤销。握手只发布已登记的能力。分发前按共享方法表检查参数、写入状态和转发目标。调度统一交给 `@actspace/agent-service`。

只有直连用户设备能在请求顶层指定 `targetHostId`。入口把业务请求交给连接插件，目标服务校验自己的配置版本、借用自己的会话。服务间收到 `forwarded: true` 时只执行本地业务。观察快照和实时事件保留来源游标，入口用自己的握手 epoch 包装。补读输出时，若其他会话占据最后几个版本，读到达到起点版本的空页也会放行增量。

会话调用按会话归属借用对应的 Harness，默认实例 `agt_main` 使用 `main`。执行前按方法核对该会话组合实际提供的服务，缺少能力时拒绝调用。处理器返回或抛错都归还租约。观察会话单独保留会话引用，撤订或断开时释放。设备断线不取消正在执行的轮次。

### 服务调用执行端

服务成员调用由 `createCallExecutor` 接入 `HostRpcOptions.application`。`member.ensure` 只为同一
`MemberBinding` 幂等建立带绑定头的访问会话，随后 `submit` 把调用号和发送者写入任务内容并要求
任务回执已经持久化。重复提交必须使用相同调用内容，否则返回冲突。执行端查询按原始任务及最多
三条 `restart:<runId>` 续跑链计算状态，第四次中断直接结束调用，不会因为会话队列仍在运行而等待或
终止无关任务。取消只中止该调用的排队或当前运行任务。终态读取接受之后的事件，聚合模型请求、令牌、
工具失败、审批耗时、子 Agent 数量和执行时长，回复按协议字节上限截断。

访问会话的 JSONL 文件头保存完整绑定和 `worker` 角色。运行时在取 Harness 前后重新检查连接服务的
`admit` 与权限上限。连接失效会使尚未开始的任务取消，已接收的任务继续使用其持久化身份完成收尾。

Space 回程随任务保存设备、Space 和上下文。仅运行中的任务可以发起电脑调用，续跑时沿原任务找回授权。待处理的调用按任务和设备隔离，任务切换时中止，设备离线时结束等待。排队消息不会取代当前回程。

Errors on the wire come in three kinds. A `HostError` is a domain refusal: code
-32000 with `data.kind`. A `HostRequestError` means the caller sent something
wrong (malformed request -32600, unknown method -32601, invalid parameters
-32602) and its message goes back as written, so throw it for every parameter
check. Anything else, including a plain `TypeError`, is a Host fault: the device
gets -32603 `Host operation failed` and the detail goes to the Host log only.

Chat 模式下，`tasks.submit` 先校验上传归属与摘要，再由 `chat-attachments.ts` 读取用户选择的文本附件。整批通过才绑定任务，模型从消息获得正文。图片、Agent 和 Plan 的附件沿用文件引用。单个文件或字符总数校验失败时，Host 返回问题文件的序号或各文件的字符数，客户端负责匹配草稿里的附件。含文本附件的任务还会按完整 `composer-task` 的 UTF-8 JSON 大小校验。1 MiB 事件中预留 160 KiB 给运行配置和事件元数据，任务超过 864 KiB 时返回 `LIMIT_EXCEEDED`，附件仍可移除或重新提交。格式与上限见[会话模式规范](../../../docs/design-docs/agent-runtime/agent-forms-and-modes.md)。

会话分叉时，`host.artifacts` 校验父会话归属和文件摘要，把已绑定任务的上传附件、工作区快照和工具产物复制为子会话独有的文件。副本保留原名，用新 ID 读取。分叉失败时只清理当次副本和元数据，父会话的上传绑定不变。

`artifacts.read` reads only the requested range. The whole-file digest check is
remembered per file version (`verified-content.ts`), so a chunked download hashes
the file once instead of once per chunk. `uploads.begin` counts a device's staged
bytes from memory.

Startup and the periodic cleanup read only the uploads that still need a look: the
staged ones, and the ones pinned for a submission whose task is not known to have
reached the ledger. `host-uploads/unsettled.json` lists them. `tasks.submit` takes a
task's uploads off the list once the task is accepted, so a Host start opens the
Session of an attachment only when its submission did not finish. An edit that
removes Turns leaves the uploads of the removed tasks alone: they are off the list,
keep their pins and stay on disk, because the journal the edit archives in
`recovery/` still refers to them. The list may name an upload that is settled or
gone, never the other way round. Data written before the list existed has no file:
the first start checks every upload once and writes it. That check cannot tell a
task an edit removed from a submission that never finished, and drops the pins of
both.

A Host with no model configured (`providers: []`) is a hand: `host.describe` reports `role: "hand"`,
`sessions.create` and `tasks.submit` answer `NO_MODEL_CONFIGURED`, and the `hand.*` methods
(`hand.tools`, `hand.evaluate`, `hand.call`, `hand.cancel`, `hand.result`, `hand.readOutput`, defined in
`@actspace/shared/host-protocol`) serve the main Harness's tools in both directions. Each peer call binds a pairing, session and call ID to an evaluation and its decision. Disabling sharing blocks new calls and output reads. Previously dispatched calls can still finish, be cancelled or return their result. `hand.service` is
the Cordis service from `@actspace/hand-service`, passed in through `HostRuntime.hand` and typed here
as `HostHandPort`, so this package does not depend on it. The device id comes from the connection's
authentication; a hand session never shows in `sessions.list`. `sessions.panel` returns the
sub-agent, background-task or context panel of a session. `hand-tools-changed` goes out on the host
topic when the tool list changes.

The sub-agent panel includes optional `childFacts` keyed by child session ID. Local, fork, Codex and
Claude Code rows use the active model, cumulative snapshot token count and a transient activity label.
Panel reads use indexed events and cache settled rows until the activation changes. No child pages are requested.

`sessions.create` takes `workspaceId` and optional `sessionId`, `agentForm` and `agentId`. With `agentId` the new
session belongs to that Agent: the Host writes the first `session/agent-set` as the session is created (the sixth
`createMainSession` argument, ownership), so the session runs that Agent's harness. Omitting it selects the default Agent, `agt_main`, which runs the main Harness. An `agentId` that is not in the roster fails with `NOT_FOUND` and names the id (it
never falls back to a base session); a Host booted without a roster service (`HostRuntime.agents`) refuses any `agentId`.

Pairing codes are 8 characters from an alphabet without `0 O 1 I L`, valid 10 minutes, one use, and
void after 5 wrong entries (`auth.ts`). The Host listens on plain `ws://`; TLS stays optional.
The Host derives providers and the default model from the settings store. The startup file accepts
optional `hostName`, `hand.permissionCeiling` and `plugins.enable` / `plugins.disable` fields.

`node-ports` contains shared CLI/Host LLM, tool and artifact adapters; the CJS
entry keeps the existing CLI compatible. Host bootstrap lives in the CLI launcher
to avoid an agent-host -> Runtime dependency cycle.

`assertWorkspacesUsableInSandbox` (node-ports) is called by `host check` and `host serve`: a
configured workspace that contains or sits inside a path the tool sandbox keeps unreadable
(for example the home directory, which holds `~/.ssh`) stops startup with a message naming
the workspace and the paths, because every command there would fail. It reads the list from
the sandbox template, not from a copy.

Tests: `pnpm --filter @actspace/agent-host test`.
Real isolated process fixture: `node --test scripts/test/host-process.test.mjs`
after building Runtime and CLI. It uses an explicit mock model.
