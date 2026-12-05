## [2026-12-05 09:40] | Task: 恢复本机面板入口与审批中文摘要

### Execution Context

- Agent ID：ui-13
- Base Model：GPT-6（Codex）
- Runtime：Codex CLI，共享工作树

### 用户诉求

恢复本机会话右栏「+」的子 Agent、后台任务入口，聊天模式仍隐藏；Space 审批托盘按已确认 demo 显示中文动作和命令/路径，复用审批原因过滤并排查其他直显位置。不提交，不启动或重启验收应用。

### ① 本机右栏面板入口

移除 WorkbenchLayout 菜单的 remote 限制，保留 composerMode 和 agentPanels 能力判断。更新本机/远端入口规范及菜单回归测试。本机列表按 sessionId 读取的实现无需修改；面板和本机 IPC 规模测试通过。

历史溯源：86589b34（种子 Agent 与手 V1）新增限制；当时规范解释远端 Bash 行没有后台跳转标签，因此给远端额外菜单入口。未发现本机后端能力缺失的依据。

### ③ 审批托盘与原因过滤

Broker 只携带 resources，IPC 却从旧 args.command 取命令。改为从已经读取的 tool/call 参数补齐 command；托盘消费已有 recovery.preview，固定标题、第二行中文动作和对象、允许按钮与确认 demo 一致。通用说明统一复用 shared 的 getApprovalReasonNotes（由并行 Web 修复提供，ApprovalParts import/re-export）；未知原因保留。Bash 结果展开区与插件审批 review 缺失回退也统一过滤。更新 Space 和中间消息区规范。

### 验证与未覆盖

- 先红后绿：首轮 9 项失败；补充的其他原因展示位置 2 项失败；最终定向 12 文件 123 项通过，最终 IPC 与 App recovery 2 文件 13 项通过。
- pnpm lint、token、主题、renderer bridge、高频读取、规模覆盖、current docs 检查通过。
- 全 desktop vitest：362 文件通过、2 文件失败、2 跳过；3684 项通过、6 项失败、5 跳过。失败位于其他并行任务的 remote-host-registry / host-pairing-progress。
- desktop typecheck 重建获授权的 shared 后仍因其他并行任务 host-pairing-progress 的 3 处 input requestId 类型错误失败；本项文件未报错；另跑 Electron tsconfig，最终只剩并行配对模块 pairing.ts:22 的 AbortSignal TS4029。
- 未覆盖：真实 Electron、本机真实会话列表及浅深主题/480px。按任务要求未启动或重启应用；主会话统一重新构建后定向验收。代码修复无待办遗留。

### 文件

- ① WorkbenchLayout.tsx、workbench-agent-panel-entries.test.tsx、front-子Agent与后台任务规范.md。
- ③ fixed-renderer-ipc.ts、runtime-v2-chat-admission-ipc.test.ts、ApprovalTray.tsx、ApprovalParts.tsx、BashRunBlock.tsx、PluginEditApproval.tsx、space-dock-parts.test.tsx、approval-reason-surfaces.test.tsx、front-space-V1-界面规范.md、front-中间消息区规范.md。
