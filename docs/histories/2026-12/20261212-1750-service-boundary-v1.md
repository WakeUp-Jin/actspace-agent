## [2026-12-12 17:50] | Task: 实现服务边界 V1 的共享契约和独立服务

### 🤖 Execution Context

- **Agent ID**　Codex 执行 A、B、C、D，编排方合入，Codex 汇总文档
- **Base Model**　文档汇总使用 GPT-6。各实现包报告未单列实际模型
- **Runtime**　macOS 本机，隔离数据目录、CLI 子进程、回环 WebSocket、模拟模型端口

### 📥 User Query

> 让 Mac 与服务器共用独立服务和一套协议。服务管理实例、模型、密钥、插件与恢复。保持渲染进程接口，服务侧完成并独立复验后再切换桌面主进程。

### 🛠 Changes Overview

**范围**　共享协议、Host 与客户端库、CLI、运行时、会话、Space、设置、模型、连接、工作区、领域插件、安装与发布脚本。提交 `5ee4aaa3`、`7aeaff9f`、`5b88ed5c`。本条覆盖 A 至 D，桌面主进程尚未切换。

- **A 共享契约**　`actspace-host/2` 用程序版本和实际能力握手。首轮独立复验发现六处缺口，第二轮补了附件重发、菜单文件操作、大 Markdown、来访实例、能力投影和 Desk 回执校验。最终 213 个方法，226 个桥成员逐项定去向。
- **B 启动和设置**　区分手动、systemd 和桌面子进程。按真实目录互斥，先装认证和恢复控制，业务启动失败仍能管理。设置和凭证分文件，由同一插件按版本写入。CLI、安装和模型连接不再从环境读取密钥。HostClient 校验握手、事件来源和代次。
- **C 实例和重启**　内置 `agt_main` 对应官方 `main`。会话、实例、服务依次选模型，三条用途路由同步切换。启动时统一恢复普通和 Space 会话。按中断轮次安排队首先续，保留暂停和停止意图，作废未决审批。加入坏尾行修复、写锁身份核对和后台命令执行前登记。远端代理先查原提交号。
- **D 协议实现**　各 Host 独立登记，调用期间保留会话组合。工作区、Git、审查、浏览器桥、Skill、Python、连接、语音等能力移入服务。按会话选 Space 工具，按当前任务保存回程。每个下游独立观察，保留来源游标。
- 同步[服务边界 V1 总览及四篇专题](../../design-docs/架构优化/服务边界-V1-01-总览.md)、[Host 部署指南](../../design-docs/agent-plugin-runtime/agent-host-guide.md)、计划和执行记录。

### 🧠 Design Intent (Why)

同一服务可以既跑本机 Space，又接待来访成员。按整个服务选工具会把本机操作送往远端，按会话保存最后一次提交又会让排队任务覆盖当前任务。服务现在依据实际执行的任务选回程。重启时靠账本、日志和远端提交号判断下一步，避免重复执行、覆盖用户停止意图或重复统计输入。

### Unverified & Leftovers（未验证与遗留）

- **执行者自测**　A 第二轮 48 文件 497 项通过，224 个 IPC 通道和 2 项预加载成员齐全。B 的 Host 164、CLI 41 项通过。C 12 包 810 项通过。D 15 包 664 项通过、4 项跳过。第二批全包测试后一次 4560 通过、14 跳过，包含上述部分测试，不能相加。
- **复验与切换**　B、C、D 独立复验进行中。E 未开始。Web 类型检查有 4 个测试文件共 8 处旧事件，交 E 连同测试协议常量更新。桌面转发、真实播放、重连、25 MiB 图片、性能、启动退出、整仓检查与 CI 均待联验。
- **真实环境**　Node 父进程和临时部署仅覆盖本机。未实装 systemd、SSH 或连接真实模型与外部引擎。原生 Seatbelt、Linux、Windows 的进程清理需复验，见[后台任务遗留](../../exec-plans/tech-debt-tracker.md#子智能体与后台任务遗留)。
- **待确认**　P0 临时签名常规校验通过、深度严格校验失败，待有效 Developer ID 和加固运行时复验。手工添加的文本模型在工具能力未知时仍可选、保留未知，待用户确认。

### 📁 Files Modified

- `packages/util/shared/src/host-protocol/index.ts`、`packages/util/shared/src/desktop-bridge/routes.ts`
- `apps/cli/src/runtime-v2/host-command.ts`、`apps/cli/src/runtime-v2/host.ts`、`scripts/agent-cli/install.sh`
- `packages/host/agent-host/src/rpc.ts`、`packages/host/agent-host/src/desk.ts`、`packages/client/client/src/host/client.ts`
- `packages/settings/settings/src/store.ts`、`packages/host/agent-host/src/node-ports/model-router.ts`、`packages/space/roster/src/service.ts`
- `packages/core/agent-service/src/task-ledger.ts`、`packages/session/session-persistence/src/recovery.ts`、`packages/session/session-persistence-jsonl/src/writer-lease.ts`
- `packages/connections/host-methods`、`packages/connections/connections`、`packages/workspace/workspace`、`packages/space/tool-space`、`packages/server-agent/remote-runner`
