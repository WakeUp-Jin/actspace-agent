## [2026-12-12 23:33] | Task: 服务边界 V2 跨服务调用与 Space 成员

### 🤖 Execution Context

- **Agent ID**　A 负责连接和调用，B 负责 Space 成员，C 负责桌面界面。编排方合入，Codex 汇总文档。
- **Base Model**　后端用 `gpt-6.3-astra`，界面用 Opus。执行者 high，独立复验 xhigh。
- **Runtime**　macOS，隔离目录、回环双 CLI、模拟模型、Playwright 无头浏览器和 CDP 操作的 Electron 开发窗口。

### 📥 User Query

> 让本机 Space 调用另一台服务上的指定实例。执行过程只存执行方。断线或重启后仍要送达结果。桌面能查看远程成员、处理审批和设置默认成员。

### 🛠 Changes Overview

- **A 连接和调用**　`65601646`、`0a818abe` 接入配对代次、方向、权限上限、名册、发件箱和调用收据。订阅区分入口与来源。根调用结束时汇总已落盘的子会话用量。首验发现并发首信卡住，已受理的调用也会因查询或取消报错被误判失败。`e4da3879` 保护调度中的会话，分开统计提交错误和查询错误，持久化重试时间。
- **契约补充**　成员面板有发送、停止、改权限和已读入口。收据带实际工作目录。成员文件走专用操作。删除旧通道和用户文件落地入口。服务用 `historyGeneration` 区分重写前后的历史。缺代次的旧文件头拒读。
- **B Space 成员**　`e4da3879` 以绑定和执行地址取代代理会话。首次调用或发文件才在执行方建会话。统计读冻结小结。投信与叫醒分开恢复。审批决定和权限版本一起提交。切手保留运行中的任务，取消未开始的调用。双向文件按交付号查收据。删除远程运行器、审批镜像和旧登记。
- **C 桌面**　`b920bbab` 按服务号和会话号打开成员。第一次调用前不挂会话。审批托盘按建议提供会话许可，权限按较新的生效收据显示。只有服务器默认成员显示切换开关。补渲染测试和模拟场景。
- 同步共享契约矩阵、包文档、服务边界设计、桌面验收场景、计划和执行记录。

**2026-12-13 B 验收和三轮修复**

- `422613a8` 修首验五项。统一降权要逐成员确认。失败保留已确认变更，不发布新默认值。首次确认未到先查原号。收紧权限同步到未发的信件。双向文件用硬链接占名。切手保留的待批任务获准后能交文件。本机按信件号找到真实运行再停止。冲突与断线分别返回 `CONFLICT` 和 `UNAVAILABLE`。
- `59cbdb1c` 修暂存名被移走或替换后重复交付和误删。放置前持久化设备号、文件号、创建时间和目标。恢复时独立核对成品与暂存。无法确认就保留现场。
- `eae91283` 处理第三次窄复验的前三项后续。意图损坏、收据损坏或缺 `ready` 只让对应交付号冲突。其他交付仍可继续。
- 真实窗口首轮由 `3e9baff7` 修具名订阅和任务更新，`1121416a` 修界面。二至四轮补齐协调者重订阅、借手审批和来源。实时待答和恢复共用展示数据。五轮后保留路径末段。见[联合验收](20261213-0312-service-boundary-window.md)。

### 🧠 Design Intent (Why)

旧代理复制执行过程。调用方在回复中途重启，可能丢掉整条回复。现在执行方持有唯一日志，调用方按地址读过程。确认丢失时按原编号查询，避免重复执行。权限和审批共用版本，迟到的收据不能覆盖新值。

### Unverified & Leftovers（未验证与遗留）

- **A 通过独立复验**　两项必改均修复。34 个绑定的 68 次并发首信及后续调用完成。核对 96 条调用，投信和叫醒各 176 次，无重复。未验永久失联且始终无法确认是否受理的结局。
- **B 首验未通过**　28/33。修后七包 879/879。进程 73 通过、1 跳过。全仓脚本 402 通过、1 跳过，包测试通过、19 跳过。额外静态检查仍报三条已有的异步调用错误。
- **B 第二次未通过**　四项和错误码通过，文件恢复扩展场景失败。修后磁盘核对 19/19，进程 6/6。
- **B 第三次窄复验通过**　只验硬链接后、收据前中止。六个反例和控制组通过。另六例手工破坏或删除内部记录，列为后续。第三次修改后 Host 201、Space 139 项通过。整份记录被删仍可能重复交付。中止可能遗留临时文件。一次启动受阻原因未明。未验物理断电、跨文件系统、检查与删除间并发替换或真实服务器。
- **C 模拟验收通过**　四处通过。桌面自测 3524 通过、5 跳过。后续定向 497 项通过。真实窗口第六轮窄复验通过。未验多设备同时答。资料库只匹配默认实例，实例模型仍显示主机默认值。
- **待用户确认**　`tool_approval_required` 增加两个可选展示字段。借手查找暂不回传脱敏表达式。
- **待确认**　编排者裁定「加入前说明」不加契约和界面。反向只开调用时可执行，不能查看过程或代答。说明放在哪里、空面板是否提供首次调用输入框，待用户确认。

### 📁 Files Modified

- `packages/host/agent-host/src/received.ts`、`packages/host/agent-host/src/member-tools.ts`、`packages/space/space/src/deliveries.ts`、`packages/space/space/src/session-state.ts`、`packages/space/space/src/test/local-member-stop.test.ts`

- `packages/connections/connections/src/calls.ts`、`packages/connections/connections/src/call-store.ts`、`packages/core/agent-service/src/service.ts`、`packages/host/agent-host/src/call-executor.ts`
- `packages/util/shared/src/host-protocol/`、`packages/util/shared/src/ipc/space.ts`、`packages/session/session-persistence-jsonl`、`apps/desktop/src/main/ipc/direct.ts`
- `packages/space/space`、`packages/approval`、`packages/stats/stats-read-model`、`packages/server-agent/remote-runner`（删除）
- `apps/desktop/src/renderer/components/space/`、`apps/desktop/src/renderer/test/space-remote-member.test.tsx`
- `scripts/test/v2-space-restart.test.mjs`、`scripts/test/v2-member-tools.test.mjs`、`scripts/test/v2-member-approval.test.mjs`
