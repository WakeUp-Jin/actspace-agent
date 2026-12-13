## [2026-12-13 19:34] | 修复会话标题与普通会话的 Agent 标记

### 执行环境

Codex（GPT-6），本地工作区。

### 用户诉求

普通会话不显示默认头像和 ActSpace 名称。未命名会话显示「新会话」，发送后自动生成便于识别的标题。保留手动标题，本次不调整滚动。

### 改动与原因

- 桌面侧栏识别本机及远端的默认 Agent，只为非默认 Agent 显示头像和名称。普通会话保留状态点和远端主机标识。
- 会话分页、列表、记录、标题栏和单会话统计统一缺省文案。「新建会话」按钮不变。侧边对话以空值识别缺标题，保留用户命名的 `New chat`。
- Host 在未命名的普通会话收到有效用户输入后，后台使用 utility 模型生成标题。超时、异常或无有效结果时取用户原文摘要。已命名会话不覆盖，历史空标题等下次有效输入，不批量扫描或改写历史。

### 验证与遗留

已通过 Host 模拟模型装配、侧栏标记、分页、标题投影、手动标题保护和侧边对话的自动化回归。未验证真实模型服务、线上远端或 Electron 实机。

### 关键文件

- `apps/desktop/src/renderer/components/sidebar/SessionRow.tsx`
- `packages/core/runtime/src/startup/boot.ts`
- `packages/core/runtime/src/startup/session-title.ts`
- `packages/util/shared/src/session-list.ts`
- `packages/stats/stats-read-model/src/usage-read-model-worker.ts`
- `packages/client/client/src/sessions/chat.ts`
- `apps/desktop/src/main/remote-hosts/sessions.ts`
