# @actspace/agent-host

`actspace-host/2` 服务由桌面子进程、手动命令或 systemd 启动。HostAdmin 用规范化目录、启动方式、PID、启动时间和随机持有号核对所有权。认证和恢复先于业务树装配，业务启动失败且清理完成时只保留最小组合。若启动和清理都失败，服务保留目录锁并终止启动，不尝试下一个组合。桌面 IPC 断开时中止启动或关闭服务，逆序清理。独立服务器停止时等待活跃轮次排空。只有所有清理成功才主动交还目录锁。清理超时或失败时保留锁，下一位写者须确认原进程已经退出。

桌面父进程从 `@actspace/agent-host/admin` 导入 `acquireDesktopLauncher`、`readHostOwner` 和 `verifyHostOwner`，核对目录和进程时无需加载业务服务。

启动检查通过后，服务在受保护的装配阶段加载业务端口。业务启动失败时，恢复组合通过离线检查器提供只读的 `plugins.getBundles`。正常启用插件包会清除对应的恢复停用记录。

握手报告程序版本、已登记的方法版本、epoch 和状态。桌面回环端口只接受本机临时令牌，对外监听使用设备配对，两者共享服务身份。模型和密钥由 [设置插件](../../settings/settings/README.md) 保存。

Deployment and operation are described in the
[Host guide](../../../docs/design-docs/agent-plugin-runtime/agent-host-guide.md).

服务从设置插件取得 `default`、`utility`、`auto-review` 三条路由。图像检查通过默认路由取当前模型。切换配置后，新请求用新绑定，已准备的请求保留原选择。启动时先等 Space 就绪，再由 `agentRuntime.recoverSessions()` 恢复会话。

服务描述与管理状态按可用的默认聊天模型报告角色。创建会话和提交任务共用 `agent-admission.ts`。指定实例可以使用独立绑定，外部引擎始终检查可用性。

## 协议登记和会话组合

`sessions.browse` 的非空搜索交给会话索引处理，缺少查询端口时返回 `MISSING_CAPABILITY`。普通浏览可从会话摘要分组。列表、普通浏览和全文搜索都隐藏内部手会话。

Host 在最小组合中登记认证、控制和恢复方法。业务树启动成功后，`createHostRpc` 装配全局协议插件。`HostRpc` 负责分发。业务插件通过 `actspace.host.methods` 向当前服务的 `HostMethodRegistry` 登记方法和版本，卸载时撤销。握手只发布已登记的能力。分发前按共享方法表检查参数、写入状态和转发目标。调度统一交给 `@actspace/agent-service`。

会话调用按会话归属借用对应的 Harness，默认实例 `agt_main` 使用 `main`。执行前按方法核对该会话组合实际提供的服务，缺少能力时拒绝调用。处理器返回或抛错都归还租约。观察会话单独保留会话引用，撤订或断开时释放。设备断线不取消正在执行的轮次。

Space 回程随任务保存设备、Space 和上下文。仅运行中的任务可以发起电脑调用，续跑时沿原任务找回授权。待处理的调用按任务和设备隔离，任务切换时中止，设备离线时结束等待。排队消息不会取代当前回程。

Errors on the wire come in three kinds. A `HostError` is a domain refusal: code
-32000 with `data.kind`. A `HostRequestError` means the caller sent something
wrong (malformed request -32600, unknown method -32601, invalid parameters
-32602) and its message goes back as written, so throw it for every parameter
check. Anything else, including a plain `TypeError`, is a Host fault: the device
gets -32603 `Host operation failed` and the detail goes to the Host log only.

会话分叉时，`host.artifacts` 校验父会话归属和文件摘要，把已绑定任务的上传附件、工作区快照和工具产物复制为子会话独有的文件。副本保留原名，用新 ID 读取。分叉失败时只清理当次副本和元数据，父会话的上传绑定不变。

`artifacts.read` reads only the requested range. The whole-file digest check is
remembered per file version (`verified-content.ts`), so a chunked download hashes
the file once instead of once per chunk. `uploads.begin` counts a device's staged
bytes from memory; only startup and the periodic cleanup read every upload's state.

A Host with no model configured (`providers: []`) is a hand: `host.describe` reports `role: "hand"`,
`sessions.create` and `tasks.submit` answer `NO_MODEL_CONFIGURED`, and the `hand.*` methods
(`hand.tools`, `hand.evaluate`, `hand.call`, `hand.cancel`, `hand.result`; types in
`@actspace/shared/host-protocol`) serve the main Harness's tools to a desktop. `hand.service` is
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
