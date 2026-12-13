## [2026-12-13 18:25] | 显示服务器 Agent 所在的服务器名

### 执行背景

根据提交 `a41b07f1` 补记。原提交标注 Claude Opus 5.5 协作。

### 用户诉求

连接多台服务器时，在选择 Agent 的地方直接看出它在哪台服务器运行。

### 改动与原因

名册、新建会话选择器、添加成员弹窗和成员行共用服务器说明。能读到名称时显示「在 {服务器名} 上」，缺少名称时保留「在服务器上」，避免多台服务器的描述完全相同。

### 验证与遗留

提交更新了 `server-agent-ui.test.tsx`。本次根据提交补记，未复跑当时版本或连接真实服务器。

### 关键文件

- `apps/desktop/src/renderer/components/space/roster/server-agent.ts`
- `apps/desktop/src/renderer/components/space/roster/NewSessionAgentPicker.tsx`
- `apps/desktop/src/renderer/components/space/dialogs/AddMemberDialog.tsx`
- `apps/desktop/src/renderer/components/space/panel/ServerMemberRow.tsx`
- `apps/desktop/src/renderer/test/server-agent-ui.test.tsx`
