## [2026-11-30 21:00] | Task: 插件修改审批卡改成一行

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话（浏览器验收交给 Sonnet 子智能体）`
- **Base Model**: `claude-opus-5-5`
- **Runtime**: `Claude Code CLI，macOS`

### 📥 User Query

> 插件修改的审批卡太啰嗦，写几种 demo 看看；用户选了 D3（一行 + 行尾关键事实），并确认：不按影响分级；"没有隔离"提示放进展开区；名字用修改名；后端给结构化的工具变化，前端不解析摘要文字。

### 🛠 Changes Overview

**Scope:** `@actspace/shared`、`@actspace/harness-repo`、`apps/desktop` 渲染端、设计文档

**Key Actions:**

- **审阅内容加结构化改动**：`PluginEditReview.changes`（可选）带新增 / 修改 / 去掉的工具和替换 / 停用的内置插件，`pluginEditReviewProblem` 校验它。旧会话没有这个字段，卡片退回用摘要。
- **工具变化算对了**：`harness-repo/src/review.ts` 新增 `toolChanges` / `reviewChanges`。复制的内置插件提供的工具算"修改"，不算"新增"；停用复制插件时工具回到内置版本，不再写"去掉工具"。摘要里多了"修改工具"一行。
- **一行卡**：`PluginEditApproval.tsx` 改成「修改插件 修改名 · 做什么 · +N -M · 关键事实」加「查看改动」「拒绝」「批准」；目的、事实行、改动、文件清单（同一插件包的前缀只写一次）和"没有隔离"提示收进展开区。`ApprovalCard` 加 `inline` 模式（按钮在头行、无底栏、容器窄时换行）。
- **纯函数**：`plugin-edit-model.ts` 加 `headlineText`、`keyFactText`、`sharedBundlePrefix`。
- **mock 场景** `?mock=plugin-edit`：自写新插件、替换内置插件、Host 插件三种待审批；mock 的 `approvals.submit` 对插件修改审批补一条 `plugin_edit_submit` 结果，批准 / 拒绝后能看到收起的那一行。
- **窄宽**：头行 `flex-wrap`，target 基础宽度取最窄宽度（`w-min`），「做什么」`w-0 min-w-12 grow truncate`，关键事实作为单独一项；从宽到窄依次是截断「做什么」→ 按钮换行 → 关键事实换行 → 极窄时关键事实截断。
- **文档**：前端规范「插件修改审批卡」重写；自进化 14 号 2.4（结构化改动、工具怎么算、提示位置）和 15 号「审批卡」同步；`FRONTEND_VERIFICATION.md` 场景表加一行；演示稿 `docs/design-docs/frontend/plugin-edit-approval-demo.html`。

### 🧠 Design Intent (Why)

审批只有一种：一次修改批一次，代码在 worktree 里写不审批。卡片平铺全部字段让每次审批都像读一份报告；大多数改动只需一眼看懂"改什么、要不要留意"。所以平时一行，需要留意的事（Host 插件、Host 能力、内核插件、替换 / 停用内置、非下一步生效）只写事实不打分，接在行尾；常驻的固定提示看久了没人读，挪进展开区。"做什么"依赖后端给的结构化字段，避免前端解析中文摘要。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：浏览器 mock（Sonnet 子智能体，Playwright + Chrome）三张卡在 1280 / 1000 / 800 / 600 / 480 / 380 宽下无重叠、无裁切；展开、diff、拒绝理由框、批准 / 拒绝后的收起行、深色主题都通过；渲染端全量测试、shared / harness-repo / plugin-manager / runtime harness / session-journal 测试、typecheck、`check:frontend-tokens`、`check:frontend-theme`、`check:docs` 通过。
- **未验证**：Electron 实机里真实 `plugin_edit_submit` 的审批卡（真实审阅内容、批准后构建生效、Host 插件的「立即重启」）。
- **小瑕疵（接受）**：窄宽时关键事实换到下一行，行首会带一个 `·`，且起点比首行的「修改插件」靠左。
- **遗留**：复制内置插件时 Host 能力通常非空（例如 `filesystem.read`），关键事实会显示 Host 能力而不是"替换内置"，这是按规则的结果；实际使用后如果觉得不合适再调顺序。

### 📁 Files Modified

- `packages/util/shared/src/runtime-v2/permission.ts`
- `packages/harness-evolution/harness-repo/src/review.ts`
- `apps/desktop/src/renderer/components/messages/PluginEditApproval.tsx`
- `apps/desktop/src/renderer/components/messages/plugin-edit-model.ts`
- `apps/desktop/src/renderer/components/messages/ApprovalParts.tsx`
- `apps/desktop/src/renderer/mock/scenarios/plugin-edit.ts`
- `apps/desktop/src/renderer/mock/handlers.ts`
- `docs/design-docs/frontend/front-中间消息区规范.md`
- `docs/design-docs/自进化的方案设计/14-自写插件底座-修改流程与生效.md`
- `docs/design-docs/自进化的方案设计/15-自写插件底座-工具与文档.md`
