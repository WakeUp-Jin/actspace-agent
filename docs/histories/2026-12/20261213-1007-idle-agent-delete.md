## [2026-12-13 10:07] | 允许删除只有空闲会话的实例

### 执行环境

Codex（GPT-6），fix-b，Node.js 22，pnpm 和 Vitest。

### 用户诉求

删除预览和确认要一致。保留原会话和原归属，阻止继续发送。运行中、排队和待续的任务要保护。

### 改动与原因

- 名册在确认时重新计算预览。会话总数与 Space 引用说明影响范围。只有忙碌会话阻止普通实例删除，成员会话从索引与 Space 引用两处检查并去重。
- 沿用名册删除通知移出成员。会话保留原实例编号。Host 在接纳新任务及编辑重发前检查原实例，避免可用的默认模型或会话选择绕过只读限制。
- 增加空闲、预览后变忙、成员尚未进入索引、删除后提交与重发的回归测试。

### 验证与遗留

名册和 Host 自动化测试通过。未启动桌面端，弹窗忙碌提示及输入框只读状态交前端另验。

### 关键文件

- `packages/space/roster/src/service.ts`
- `packages/space/roster/src/test/service.test.ts`
- `packages/space/roster/README.md`
- `packages/host/agent-host/src/agent-admission.ts`
- `packages/host/agent-host/src/test/rpc.test.ts`
