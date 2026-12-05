## [2026-12-05 09:31] | Task: 手机网页审批改用中文动作标题

### 🤖 Execution Context

- **Agent ID**: `ui-5`
- **Base Model**: `GPT-6 Codex`
- **Runtime**: `Codex workspace`

### 📥 User Query

> 按已确认 demo 第⑤项建议，手机网页审批显示中文动作，隐藏通用英文确认句，保留未知规则理由和出沙箱提示；不改桌面端，不提交、不 build、不重启验收环境。

### 🛠 Changes Overview

**Scope:** `apps/web`、`@actspace/shared`、对应规范。

- 审批标题显示「运行命令」「删除文件」「修改文件」「读取文件」；路径仍在详情中，未知工具用工具名。
- 所有未知规则原因按顺序显示在详情下方，环境提示仍单独保留。
- 新增共享 `getApprovalReasonNotes(reason?: string): string[]` 根入口导出，过滤列表与桌面端现有六条一致；桌面端迁移由 ui-13 负责。
- 更新 Web/PWA 审批规范及 util 包说明，先补红测试再实现。

### 🧠 Design Intent (Why)

网页原先直接用首条 Host reason 作为标题，导致中文界面出现通用英文问句；动作与规则理由分开后，用户先看操作，再看必须保留的自定义理由。共享过滤函数避免两端后续维护两份列表；仅处理本次请求文本，不读取会话历史。

### 验证

- 红测试：web 审批卡 7 失败 / 9 通过；shared 新测试 7 失败。
- 绿测试：web 全包 36 文件 / 173 项；shared 全包 41 文件 / 391 项。
- 两包 typecheck、pnpm lint、frontend-tokens、frontend-theme、current-docs、hot-path-reads、scale-tests 均通过。
- 源码检查：列表摘要和会话状态不读取 reason；页面内通知复用 ApprovalCard；当前网页无系统推送实现。

### Unverified & Leftovers（未验证与遗留）

- 未进行真实浏览器、手机或 Electron Computer Use；主会话统一复验浅深主题、窄屏、对话卡与底部审批面板，检查自定义理由及出沙箱提示。
- 按任务约束未 build、未重启、未提交，未修改验收环境数据。桌面端切换由 ui-13 在其任务内完成。

### 📁 Files Modified

- `apps/web/src/pages/approvals/describe-approval.ts`
- `apps/web/src/pages/approvals/ApprovalCard.tsx`
- `apps/web/src/pages/approvals/test/ApprovalCard.test.tsx`
- `packages/util/shared/src/approval-reasons.ts`
- `packages/util/shared/src/index.ts`
- `packages/util/shared/src/test/approval-reasons.test.ts`
- `packages/util/README.md`
- `docs/design-docs/frontend/front-web-pwa客户端规范.md`
