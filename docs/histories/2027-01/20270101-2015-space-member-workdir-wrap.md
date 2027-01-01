## [2027-01-01 20:15] | Task: 修复 Space 成员头部工作目录省略并修正实际目录取值

### 🤖 Execution Context

- **Agent ID**: `actspace.main` 子成员（前端开发）
- **Base Model**: `deepseek-flash`
- **Runtime**: ActSpace Agent（Space 成员任务 T55）

### 📥 User Query

> Space 成员会话头部在窄窗口下工作目录路径被省略，最后一级目录看不到；同时页头工作目录取值不准确。要求长路径在可用空间内完整自然换行，优先在路径分隔、空格等自然边界折行，超长连续目录名也可断开；不横向溢出、不裁切、不重叠；保留完整可选文本且不插入复制字符。短路径和默认工作区不无谓增加行数；图标与「工作目录 ·」单行且与路径首行对齐，续行尽量与路径开头对齐，特别窄时路径可自然独占一行。保留服务器无目录隐藏逻辑、设置/留下按钮及模型信息；不改后端、实际运行目录、持久化、协议、权限或无关界面。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（Space 成员头部、mock 会话目录）、`docs`

**Key Actions:**

- **共享路径换行组件（`WorkDirMeta.tsx`）**：新增成员头部工作目录元信息组件。外层 `flex min-w-0 max-w-full items-start gap-1.5` 固定图标与标签单行，图标 `mt-0.5 shrink-0` 对齐路径首行；内层 `flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5` 让标签 `shrink-0 whitespace-nowrap` 与路径 `min-w-0 flex-1 min-w-16 [overflow-wrap:anywhere]` 对齐；短路径和默认工作区单行，特别窄时路径自然落到下一行，完整路径保留纯文本可选中、无省略/裁切/横向溢出。补充 `data-member-workdir`、`data-member-workdir-label`、`data-member-workdir-path` 测试标记。
- **头部取值修正（`MemberHeader.tsx`、`SpaceSessionView.tsx`）**：`MemberHeader` 新增可选 `sessionWorkspaceRoot`，由 `SpaceSessionView` 传入当前成员会话快照的 `sessionRecord?.meta.workspaceRoot`。本机展示按 `spaceWorkDir ? sessionWorkspaceRoot || member.workDir || spaceWorkDir : member.workDir || "默认工作区"` 解析：本机成员实际会话目录优先（覆盖成员自选目录、工作树、继承 Space、默认工作区），Space 记录缺 `workDir` 时保留「默认工作区」回退，不修改后端、运行目录、协议或持久化。服务器成员继续由 `ServerMemberHeaderParts` 显示 `member.workDir`，无目录时不显示，并同样复用 `WorkDirMeta` 换行。
- **mock 会话目录同步（`space-fixture.ts`、`space-store.ts`、`space-handlers.ts`）**：种子会话、`addMember` 以及 mock 创建/更新 Space 目录时同步本机会话 `workspaceRoot`（有 worktree 的成员保留 worktree 路径），让 `?mock=space` 页面与真实会话快照语义一致。
- **回归测试**：
  - 新增 `apps/desktop/src/renderer/test/space-member-header.test.tsx`（4 项）：同前缀不同末段的成员实际目录覆盖 Space 目录且无 `truncate`、路径可 `[overflow-wrap:anywhere]`；`SpaceSessionView` 传递当前会话快照目录，成员切换和 `workspaceRoot` 更新不串会话；无目录本机回退「默认工作区」、服务器无目录隐藏、服务器有目录同样可换行；继承 Space 目录、worktree 实际目录和原始路径值保留。
  - 扩展 `apps/desktop/scripts/test-member-settings-layout.mjs`：在真实 Chrome 中覆盖本机/服务器、短路径、默认工作区、长 macOS 路径、含空格中文、连续长段、Windows 路径、服务器无目录，宽度 `600/480/1200/360` 与浅深主题；断言完整文本、可选中、无裁切、无横向溢出、无重叠、最后一级目录完整可见、续行左缘对齐、图标与单行标签对齐、特别窄时路径自然独占行、短路径/默认工作区不增高，并在 `600/light` 校验「设置」「留下」弹窗开关。
  - 更新 `apps/desktop/src/renderer/test/space-file-preview.test.tsx`：种子会话改为使用 Space 工作目录后，文件预览用例对「会话执行根」的预期同步为 `/Users/mock/code/checkout-web`（仍验证不是普通会话的 `/tmp/other`）。
- **文档同步**：更新 `front-space-V1-界面规范.md` 第 8 节新增工作目录元信息行（实际目录来源与折行规则）；`FRONTEND_VERIFICATION.md` 补充 `test:member-settings-layout` 覆盖说明；`feature-release-notes.md` 在 `2027-01-01`「问题修复」追加用户可见条目。

### 🧠 Design Intent (Why)

- 原实现把工作目录放进 `truncate` 单行，窄窗口下直接裁掉路径末段；改为图标/标签固定单行、路径在剩余宽度内自然换行，并允许 `overflow-wrap:anywhere` 兜底超长连续目录名，保证末级目录始终完整。
- 原 `MemberHeader` 对所有本机成员固定取 `SpaceDetail.space.workDir`，但本机成员允许独立 `workDir`（以及 worktree），当前 `SpaceService.#detail` 的本地成员视图又未投影 `SpaceMemberView.workDir`。在不改后端的前提下，优先复用当前会话快照的实际 `workspaceRoot`，缺失时按成员目录、Space 目录、默认工作区回退，避免前端拼接假路径或跨会话混用；服务器成员保持原显示/隐藏契约。
- 测试复用真实 Chrome 布局回归并补充组件级快照集成测试，覆盖旧实现会失败的点，且不依赖 Electron 或 Provider。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：旧实现先跑回归失败：`space-member-header.test.tsx` 3 项失败（`tmp/bug6/unit-before.log`）；扩展后的 Chrome 回归超时失败（`tmp/bug6/browser-before.log`）。实现后 Vitest 4/4 PASS（`tmp/bug6/unit-after.log`）；Chrome 回归 PASS（`tmp/bug6/browser-after.log`，含设置区 20 项、成员头部 60 项及 `server-none` 6 项断言）；`?mock=space&pushes=off` 实际页面打开「结算页改版」的「前端 Agent」标签确认头部文本含 `/Users/mock/code/checkout-web`（`tmp/bug6/app-page-check.log`）。前后对照 PNG 位于 `tmp/bug6/before-*.png` / `after-*.png`，覆盖本机继承长路径 600/480/1200 浅深主题、成员不同末段、中文含空格、连续长段、Windows 路径、服务器长路径、短路径与默认工作区；截图脚本 `tmp/bug6/capture.mjs`。
- **工程检查**：定向 Space 相关测试 9 个文件 155 项通过（`tmp/bug6/space-related-tests.log`），核心复跑 5 个文件 95 项通过（`tmp/bug6/final-related-tests.log`）；最终 Chrome 回归 PASS（`tmp/bug6/browser-final.log`）；Desktop typecheck、`pnpm lint`、`check:frontend-tokens` / `theme` / `renderer-bridge`、`check:hot-path-reads` / `scale-tests`、`npm run ci`、`check:docs` / `current-docs` / `desktop-release.mjs check-notes`、site `test` / `check` / `build` / `fonts:check`（仅既有 22 字子集提示）均通过，日志在 `tmp/bug6/`。
- **`pnpm test:changed`**：首轮失败于未构建 Electron 主进程产物（`desktop-forwarding` / `v2-space-restart` 找不到 `dist-electron`）及种子目录更新后的 `space-file-preview` 预期；执行 `pnpm --filter @actspace/desktop build:electron` 并同步该预期后，最终 `tmp/bug6/test-changed-final.log` 中 14 个脚本测试全部通过，Desktop 403 个测试文件 / 4576 项通过，仅剩 1 项基线既有失败：`space-dock-parts.test.tsx`「运行绿点常亮，只有待审批黄点低频闪烁」——核心 `StatusPills.tsx` 在基线 `829fa464a` 就用 `aria-hidden` 包裹 `StatusMark`，而测试按 `role="img"` 查询运行中，静态核对与本次改动无关，未修改该无关界面或测试。
- **未验证**：只在浏览器 renderer 的 mock 场景和隔离布局页验证，未在真实 Electron 窗口、真实后端 Space 会话（含真实本地成员独立目录/工作树）里目视验收；CI 的 Linux Chrome 字体度量未在本轮实际运行；独立验收由验收成员另行执行，本回报不代替验收。
- **遗留**：无阻塞性遗留。后端 `SpaceMemberView.workDir` 本地投影仍未修改（本轮协调确认不改后端，用会话快照兜底）；若后续后端补齐本地成员目录字段，可再统一简化取值。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/session/WorkDirMeta.tsx`（新增）
- `apps/desktop/src/renderer/components/space/session/MemberHeader.tsx`
- `apps/desktop/src/renderer/components/space/session/ServerMemberHeaderParts.tsx`
- `apps/desktop/src/renderer/components/space/session/SpaceSessionView.tsx`
- `apps/desktop/src/renderer/mock/space-fixture.ts`
- `apps/desktop/src/renderer/mock/space-store.ts`
- `apps/desktop/src/renderer/mock/space-handlers.ts`
- `apps/desktop/src/renderer/test/space-member-header.test.tsx`（新增）
- `apps/desktop/src/renderer/test/space-file-preview.test.tsx`
- `apps/desktop/scripts/test-member-settings-layout.mjs`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/releases/feature-release-notes.md`
- `docs/histories/2027-01/20270101-2015-space-member-workdir-wrap.md`（新增）
