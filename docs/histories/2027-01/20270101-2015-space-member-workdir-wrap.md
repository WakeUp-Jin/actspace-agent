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

## [2027-01-01 21:10] | T58 返工：刷新成员路径、保留复制原文与目录边界

### 🤖 Execution Context

- **Agent ID**: `actspace.main` 子成员（前端开发）
- **Base Model**: `deepseek-flash`
- **Runtime**: ActSpace Agent（Space 成员任务 T58，Bug 6 返工）

### 📥 User Query

> T56/T57 独立验收确认需返工：① 真实 `ClientSessionStore.applyJournalUpdate` 收到合法 `session/workspace-set` 后 `projectionValues.workspaceRoot` 已更新，但 `snapshot.workspaceRoot` 与 `selectChatSession(...).meta.workspaceRoot` 仍为旧根，要求按真实契约修正客户端读取/快照投影并覆盖真实 Store→selector→成员页，不改后端/执行权限，同步 mock 的 `spaces.update`。② 会话加载时工作树成员已知 `worktree.path` 却先显示 Space 根；核实真实 `localMember.workDir` 不进 `SpaceDetail` 视图，不能靠给本机 mock 补 workDir 掩盖；会话已有真实根时即使 Space 缺 `workDir` 也优先显示。③ 连续空格路径的真实 Selection 与实际复制必须逐字一致，仅 `Range.toString()` 不足，使用真实 Selection 和隔离浏览器复制且不改用户剪贴板。④ 600px 下 `/fixtures1/checkout-web`、`/fixtures/workspaces/checkout-web` 末段被硬拆，要求优先在 `/`、`\` 目录边界折行，放得下的末级短名保持整体，超长连续段仍可兜底断行，不插入可复制字符；保留模型、设置/留下按钮、短路径与服务器无目录行为；补充 file-preview 成员独立根正例；正式浏览器回归尽量定位旧版也存在的 DOM。

### 🛠 Changes Overview

**Scope:** `packages/client/client`（真实会话 Store）、`apps/desktop`（成员头部、mock 会话更新、回归）、`docs`

**Key Actions:**

- **客户端增量投影同步（`packages/client/client/src/sessions/session.ts`）**：`applyJournalUpdate` 在构造 `nextSnapshot` 时把本次 `update.values.workspaceRoot` 同步进 `snapshot.workspaceRoot`（省略时保留旧值、显式 `null` 保留语义）；既有事件序号/过期/gap 校验不变，每事件 O(1) 字段拷贝，不随会话长度增长。`selectChatSession` 现立即返回新根，共享的 desktop / web 消费者一并受益。新增 `packages/client/client/src/test/session-store.test.ts` 覆盖增量根、`projectionValues`、`selectChatSession`、无关增量保留、重复/落后更新不覆盖、gap 拒绝。
- **成员路径取值与加载态（`MemberHeader.tsx`、`SpaceSessionView.tsx`）**：`MemberHeader` 新增 `sessionWorkspaceResolved`；本机解析顺序改为「当前会话真实根 → `member.worktree.path`/成员目录 → 已就绪时 Space 目录或「默认工作区」」；会话未就绪/失败且无明确成员目录时隐藏工作目录行，不把 Space 公共根当成实际路径，Space 缺 `workDir` 不覆盖会话真实根。服务器分支保持原逻辑。确认真实 `localMember(...).workDir()` 是 `MemberPort` 内部接口，`SpaceDetail` 本机成员仅展开存储成员（含 `worktree.path`）和状态；mock 未给本机成员虚填 `workDir`。`space-member-header.test.tsx` 覆盖真实 `ClientSessionStore→selectChatSession→SpaceSessionView` 增量、加载/切换 te/be 工作树、未知独立目录不显示公共根、Space 缺目录时显示会话根。
- **mock `spaces.update` 可观察同步（`mock/clock.ts`、`mock/space-handlers.ts`）**：更新 Space `workDir` 时同步本地非工作树会话（含协调者）并发出 `sessionLive` 的 `resync-required`（工作树成员保持原根）；`space-api.test.ts` 覆盖本地共享会话同步、工作树成员不变与事件集合。`space-file-preview.test.tsx` 补一条成员会话根与 Space 目录不同的正例，仍保留原普通会话 `/tmp/other` 严格断言。
- **路径空白与目录边界（`WorkDirMeta.tsx`）**：路径按 `/`、`\` 分成不插入文本字符的 `<span>` 段（含分隔符），段落 `inline-block max-w-full whitespace-pre-wrap align-top [overflow-wrap:anywhere]`；内层 flex 改 `items-start`，图标与标签对齐路径首行。连续空格用 `pre-wrap` 原样保留；短目录段作为整体在目录边界折行，放得下的末级短名不被拆开；超长连续目录名单段在 `max-w-full` 内 `overflow-wrap:anywhere` 兜底；DOM 文本、`title`、真实 Selection 与剪贴板逐字一致；无额外文本节点或零宽字符。
- **真实 Chrome 回归（`test-member-settings-layout.mjs`）**：新增 `local-double-space`、`local-segment-fixtures1`、`local-segment-workspaces`、`local-session-root-no-space`、`local-worktree-loading`、`local-loading-no-shared-root` 等场景；测试用 TreeWalker 跨分段统计行文本，读取真实 `window.getSelection().toString()` 并在隔离无头 Chrome 上下文中通过 `Meta+C` + `clipboard.readText()` 核对实际复制文本（先写哨兵，不改系统剪贴板）；断言目录边界、末级整段、横向/纵向不裁切、加载/隐藏行为和模型/设置/留下操作。兼容旧版 DOM 选择器（`p b` / `span.truncate`）以便旧实现失败时落到真实文本/裁切/复制断言而不是仅等待新选择器。
- **文档同步**：更新 `front-space-V1-界面规范.md` 第 8 节工作目录数据来源（含 `localMember` 澄清、加载/隐藏规则、增量刷新）与分段/空白规则；`FRONTEND_VERIFICATION.md` 更新 `test:member-settings-layout` 覆盖说明；`feature-release-notes.md` 将 2027-01-01 该修复条目更新为最终用户可见行为。

### 🧠 Design Intent (Why)

- **根因一（增量根不刷新）**：真实后端以 `session/workspace-set` 追加事件，经 live `journal-update` 到 `ClientSessionStore`；之前 `applyJournalUpdate` 只更新了投影值，没有像其他快照字段一样把 `workspaceRoot` 写进 `snapshot`，而聊天 selector 只读 `snapshot.workspaceRoot`。在客户端 Store 的增量快照投影处修复比让 UI 拼装或强刷更贴近契约，也同时修复 Web/桌面共享消费者；不改 Host、后端或执行权限。
- **根因二（加载空窗回退 Space 根）**：本机成员视图不含独立目录字段，工作树成员的目录只能由 Space 详情里的 `member.worktree.path` 在会话快照到达前提供；对无工作树的未知独立目录，宁可暂不显示 Space 公共路径，也不冒充实际目录，等会话快照给出真实根。
- **根因三（复制空白与生硬拆行）**：默认 `white-space: normal` 折叠连续空格导致 Selection/剪贴板丢字符；仅用 `overflow-wrap:anywhere` 时 Chrome 会在末级短目录内部/连字符处硬拆。按目录分隔符切段并用不产生文本节点的元素提供目录边界，既让整段短目录保持在一起，又保留超长连续段的兜底断行，且 DOM、选区和剪贴板完全一致。
- **测试可证伪**：旧实现（1383a6f52）在隔离临时脚本中注入旧组件后，正式回归分别真实失败于 Selection 折叠双空格、末级 `checkout-web` 被拆成 `ch...eckout-web`、加载期显示 Space 公共根；真实 Store 回归与原始 T56/T57 证据相互印证。

### Unverified & Leftovers（未验证与遗留）

- **红测与旧实现对照**：`t58-red-client-store.log`（1 failed / 19 passed，snapshot 仍旧根）；`t58-red-desktop.log`（5 failed / 60 passed：Store 链路、Space 缺目录会话根、工作树加载、未知目录隐藏、mock 更新事件）；正式浏览器回归注入 1383a6f52 旧组件后分别失败于 `t58-old-browser-copy.log`（Selection 双空格折叠）、`t58-old-browser-segments.log`（末段 `ch|eckout-web` 拆行）、`t58-old-browser-worktree.log`（加载显示 `/Users/example/projects/shared-alpha` 而非 worktree 路径），均为真实 DOM/文本/布局断言。
- **修复后验证**：`t58-client-store-green.log`（20 passed）；最终浏览器回归 `t58-browser-final.log` 通过；`t58-desktop-related.log`（Space/服务器成员 10 文件 179 passed，含分段落与真实 Store 链）；`@actspace/client` 全包 28 文件 252 passed（1 既有跳过，`t58-client-test.log`）；`t58-browser-green.log`（20 设置区 + 96 条成员头部用例 PASS，含 Selection/隔离剪贴板、所有路径/宽度/主题、目录边界与加载/隐藏场景）；真实页面 `tmp/bug6/t58-verify.mjs` / `t58-verify.log` / `t58-verify.json`（`?mock=space&pushes=off`，600px 双空格与 fixtures1/workspaces 精确复制与分段折行、mock `spaces.update` 和真实 `journal-update` 即时刷新、te/be 延迟 1.5s 加载期间全程只出现工作树路径），新截图 `tmp/bug6/t58-after-*.png`（双空格 600 浅/深、fixtures1/workspaces 600、space-update 1250、journal-update 1250、worktree-loading te/be 1250）。原 T56/T57 证据 `tmp/t56/` 与 `logs/t56-*` 原样保留。
- **工程检查**：client 与 desktop typecheck、web typecheck/test 通过（`t58-typecheck.log`、`t58-web.log`）；`pnpm lint`、`check:frontend-tokens` / `theme` / `renderer-bridge`、`check:hot-path-reads`、`check:scale-tests`、`check:perf-guards`、`check:guard-data`、`check:packages`、`npm run ci`、`check:docs` / `current-docs` / `desktop-release.mjs check-notes`、site `test` / `check` / `build` / `fonts:check`（仅既有缺字提示）均通过（`t58-lint.log`、`t58-guards.log`、`t58-ci.log`、`t58-docs.log`、`t58-site.log`）。
- **`pnpm test:changed`**：范围 2 个改动包、2 个直接依赖包、24 个脚本测试及静态检查；18/19 通过（`t58-test-changed.log`），Desktop 403 文件 / 4583 项通过，仅剩既有无关基线失败 `space-dock-parts.test.tsx:313`「运行绿点常亮，只有待审批黄点低频闪烁」（已验证基线 829fa464a 同错，未混修）；另 7 skipped、4 expected fail、2 skipped files。
- **未验证**：未在真实 Electron 窗口目视验收；未在真实后端会话上执行 `updateSessionWorkspace`（用真实 Store 链 + mock 真实形态 journal-update + 原 T57/T56 证据验证）；Linux Chrome 字体度量未实测；独立验收由验收成员另行执行。
- **遗留**：无阻塞性遗留。`SpaceDetail` 本机成员仍不含 `workDir`（不改后端）；本机成员若在会话快照到达前使用未知独立目录，头部先不显示工作目录行，快照到达后显示真实根，这是有意的防误报行为。

### 📁 Files Modified

- `packages/client/client/src/sessions/session.ts`
- `packages/client/client/src/test/session-store.test.ts`
- `apps/desktop/src/renderer/components/space/session/WorkDirMeta.tsx`
- `apps/desktop/src/renderer/components/space/session/MemberHeader.tsx`
- `apps/desktop/src/renderer/components/space/session/SpaceSessionView.tsx`
- `apps/desktop/src/renderer/mock/clock.ts`
- `apps/desktop/src/renderer/mock/space-handlers.ts`
- `apps/desktop/src/renderer/test/space-member-header.test.tsx`
- `apps/desktop/src/renderer/test/space-file-preview.test.tsx`
- `apps/desktop/src/renderer/test/space-api.test.ts`
- `apps/desktop/scripts/test-member-settings-layout.mjs`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/releases/feature-release-notes.md`
- `docs/histories/2027-01/20270101-2015-space-member-workdir-wrap.md`
