## [2026-12-12 23:33] | Task: 服务边界 V2 跨服务调用与 Space 成员

### 🤖 Execution Context

- **Agent ID**　A 负责连接和调用，B 负责 Space 成员，C 负责桌面界面。编排方合入，Codex 汇总文档。
- **Base Model**　后端用 `gpt-6.3-astra`，界面用 Opus。执行者 high，独立复验 xhigh。
- **Runtime**　macOS，隔离目录、回环双 CLI、模拟模型和 Playwright 无头浏览器。

### 📥 User Query

> 让本机 Space 调用另一台服务上的指定实例。执行过程只存执行方。断线或重启后仍要送达结果。桌面能查看远程成员、处理审批和设置默认成员。

### 🛠 Changes Overview

- **A 连接和调用**　`65601646`、`0a818abe` 接入配对代次、方向、权限上限、名册、发件箱和调用收据。订阅区分入口与来源。根调用结束时汇总已落盘的子会话用量。首验发现并发首信卡住，已受理的调用也会因查询或取消报错被误判失败。`e4da3879` 保护调度中的会话，分开统计提交错误和查询错误，持久化重试时间。
- **契约补充**　成员面板有发送、停止、改权限和已读入口。收据带实际工作目录。成员文件走专用操作。删除旧通道和用户文件落地入口。服务用 `historyGeneration` 区分重写前后的历史。缺代次的旧文件头拒读。
- **B Space 成员**　`e4da3879` 以绑定和执行地址取代代理会话。首次调用或发文件才在执行方建会话。统计读冻结小结。投信与叫醒分开恢复。审批决定和权限版本一起提交。切手保留运行中的任务，取消未开始的调用。双向文件按交付号查收据。删除远程运行器、审批镜像和旧登记。
- **C 桌面**　`b920bbab` 按服务号和会话号打开成员。第一次调用前不挂会话。审批托盘按建议提供会话许可，权限按较新的生效收据显示。只有服务器默认成员显示切换开关。补渲染测试和模拟场景。
- 同步共享契约矩阵、包文档、服务边界设计、桌面验收场景、计划和执行记录。

### 🧠 Design Intent (Why)

旧代理复制执行过程。调用方在回复中途重启，可能丢掉整条回复。现在执行方持有唯一日志，调用方按地址读过程。确认丢失时按原编号查询，避免重复执行。权限和审批共用版本，迟到的收据不能覆盖新值。

### Unverified & Leftovers（未验证与遗留）

- **A 通过独立复验**　两项必改均修复。34 个绑定的 68 次并发首信及后续调用完成。核对 96 条调用，投信和叫醒各 176 次，无重复。未验永久失联且始终无法确认是否受理的结局。
- **B 等独立复验**　首验 28/33。修复离线统一降权误报成功、首次确认前的过期权限和发件箱收紧、双向文件放置中断后重复交付、切手保留任务回传文件、本机按信件编号停单轮。冲突与断线各有明确错误码。双 CLI 重放五项及错误码通过，含创建、同步、硬链接后三个进程中止点。未验机器断电、专用小盘写满、真实服务器和真实模型。
- **B 文件恢复复验**　停机期间移走或替换暂存名曾导致双向重复交付及误删。两端现于硬链接前持久化文件身份，恢复时独立核验成品与暂存。双 CLI 六个反例重放通过。仓库测试另验两名均被替换、同一文件被改写时保留现场并返回冲突。
- **C 模拟验收通过**　按地址查看、空面板、托盘和默认成员开关均通过。桌面自测 3524 通过、5 跳过。后续定向 497 项通过。真实 Electron 合验未做。未验多设备同时答。窄屏只看空面板和托盘。权限反馈被遮挡，只核对了 DOM。资料库只匹配默认实例，实例模型仍显示主机默认值。
- **待确认**　编排者裁定「加入前说明」不加契约和界面。反向只开调用时可执行，不能查看过程或代答。说明放在哪里、空面板是否提供首次调用输入框，待用户确认。

### 📁 Files Modified

- `packages/connections/connections/src/calls.ts`、`packages/connections/connections/src/call-store.ts`、`packages/core/agent-service/src/service.ts`、`packages/host/agent-host/src/call-executor.ts`
- `packages/util/shared/src/host-protocol/`、`packages/util/shared/src/ipc/space.ts`、`packages/session/session-persistence-jsonl`、`apps/desktop/src/main/ipc/direct.ts`
- `packages/space/space`、`packages/approval`、`packages/stats/stats-read-model`、`packages/server-agent/remote-runner`（删除）
- `apps/desktop/src/renderer/components/space/`、`apps/desktop/src/renderer/test/space-remote-member.test.tsx`
- `scripts/test/v2-space-restart.test.mjs`、`scripts/test/v2-member-tools.test.mjs`、`scripts/test/v2-member-approval.test.mjs`
