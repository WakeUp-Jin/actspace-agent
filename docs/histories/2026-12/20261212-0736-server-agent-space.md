## [2026-12-12 07:36] | 让服务器 Agent 加入 Space

### 执行背景

根据提交 `7b4d7a72`、`85aee35c` 补记。原提交标注 Claude Sonnet 5.5 协作。

### 用户诉求

让协调 Agent 能把工作交给服务器上的 Agent，也能只借用服务器的工具。

### 改动与原因

- 名册、新建会话、Space 添加成员和成员面板接入服务器。成员可以收发消息、更新看板和交付文件。各 Space 分别决定让服务器执行任务还是只出借工具。
- 补齐服务器端 Space 上下文和工具注册，修复 Host 启动受阻、缺少本地 Space 工具时无法创建主 Agent 的问题。
- 这两次提交使用的远程运行器和代理会话随后由[服务边界 V2](20261212-2333-service-boundary-v2.md)替代。借用工具的后续变更见[服务边界 V3](20261213-0026-service-boundary-v3.md)。

### 验证与遗留

两次提交包含桌面端、插件注册和生命周期回归用例。本次根据提交补记，未复跑当时版本，未核实真实服务器上的完整流程。

### 关键文件

- `apps/desktop/src/renderer/components/space/dialogs/AddMemberDialog.tsx`
- `packages/server-agent/tool-space-remote/src/plugin.ts`（当时路径）
- `packages/core/runtime/src/harness/agent-factory-plugin.ts`
- `docs/design-docs/多智能体协作/agent-space-服务器Agent.md`
