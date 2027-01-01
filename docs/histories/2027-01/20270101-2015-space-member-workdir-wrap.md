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
- `apps/desktop/src/renderer/test/space-member-header.test.tsx`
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

## [2027-01-01 21:26] | T61 返工：按真实 null 判断会话就绪，未解析时隐藏工作目录

### 🤖 Execution Context

- **Agent ID**: `actspace.main` 子成员（前端开发）
- **Base Model**: `deepseek-flash`
- **Runtime**: ActSpace Agent（Space 成员任务 T61，Bug 6 返工）

### 📥 User Query

> T60 复验确认只剩冷加载空窗：`sessionRecord` 真实类型为 `SessionRecord | null`，未缓存时 `useSessionTranscript` 返回 `null`，`SpaceSessionView` 却用 `sessionRecord !== undefined` 误判已就绪，导致无 `worktree`、无 `member.workDir` 的成员在 1.5s 延迟加载期间先显示 Space 公共根（T59 实测 250ms 显示 `/Users/mock/code/checkout-web`，MutationObserver 约 1524ms）。同时 `MemberHeader` 在未解析/错误且 Space 无 `workDir` 时仍提前显示「默认工作区」。要求：按真实契约修复就绪判断；未就绪或错误且无明确成员目录时即使 Space 无 `workDir` 也隐藏工作目录，不提前显示「默认工作区」，仅会话已就绪且无真实根/成员目录时才回退 Space 目录或「默认工作区」，有 `worktree.path` 时仍直接显示；补单元与真实 Chrome 回归并保留原始证据；不改后端、权限、协议或无关界面。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（成员头部、回归）、`docs`

**Key Actions:**

- **真实就绪判断（`SpaceSessionView.tsx`）**：`MemberHeader` 的 `sessionWorkspaceResolved` 从 `sessionRecord !== undefined` 改为 `sessionRecord !== null`，与 `use-session-transcript.ts` 的 `SessionRecord | null` 及 `NO_CHAT_RECORD` 返回 `null` 的真实契约一致；加载中、读取失败均视为未解析。
- **未解析目录隐藏（`MemberHeader.tsx`）**：本地成员回退改为 `sessionWorkspaceResolved ? spaceWorkDir || "默认工作区" : undefined`。未就绪/错误时只有当前会话根、`member.worktree.path` 或明确 `member.workDir` 会显示；没有明确成员目录时整行隐藏（模型、设置、留下等仍显示），不再把 Space 公共根当成实际路径，也不提前显示「默认工作区」。会话已经就绪且无真实根/成员目录时，才回退 Space `workDir` 或「默认工作区」；服务器成员分支未改动。
- **回归测试（`space-member-header.test.tsx`）**：测试夹具改用真实 `sessionRecord: null`；新增 `h.projection` 模拟错误态；扩展原加载测试覆盖加载→错误→就绪恢复，并新增「加载或错误无明确成员目录且 Space 无 `workDir` 不显示默认工作区，就绪确认无根才回退」用例。
- **真实 Chrome 布局回归（`test-member-settings-layout.mjs`）**：新增 `local-loading-no-space-root` 场景，未解析且 Space 无 `workDir` 时断言工作目录行为 `null`、头部文本不含「默认工作区」和「工作目录」。
- **真实页面冷加载回归（`tmp/bug6/t61-cold-doc.mjs` / `t61-cold-doc.json`）**：在 `?mock=space&pushes=off` 下用真实 mock 数据和 MutationObserver 覆盖：Space 有/无 `workDir` 的 1.5s 延迟加载、有/无 Space `workDir` 的读取失败错误态、`agt_te`/`agt_be` 工作树成员加载、加载中切换成员、真实 `session/workspace-set` 增量与 mock `spaces.update` 后再次切换；所有场景全延迟段无公共根或「默认工作区」闪现。原始 T59 证据保持只读未覆盖。
- **文档同步**：`front-space-V1-界面规范.md` 第 8 节明确未就绪/失败无明确成员目录时隐藏且不提前显示「默认工作区」；`FRONTEND_VERIFICATION.md` 补充布局回归覆盖；`feature-release-notes.md` 补充用户可见行为。

### 🧠 Design Intent (Why)

- `useSessionTranscript` 未缓存时返回 `sessionRecord: null`，而早期代码把它与 `undefined` 混用；用真实 null 哨兵判断后，加载/错误态不再错误触发 Space 目录回退。
- 会话未解析时，Space 的 `workDir` 只是公共目录，不是该成员的执行目录；对没有 `worktree.path` 或明确 `member.workDir` 的成员隐藏工作目录行比显示公共路径或默认值更准确。对工作树成员仍保留立即可见的 `worktree.path`。
- 测试同时覆盖纯 UI 与真实 Store/renderer 路径；错误态测试通过重新挂载（组件为 `memo`，相同 props 的 `rerender` 不会绕过浅比较）真实进入 `cell.status === "error"` 分支。

### Unverified & Leftovers（未验证与遗留）

- **红测**：`tmp/bug6/t61-red-unit.log` 2 failed / 8 passed（加载态显示公共根与默认工作区）；`tmp/bug6/t61-red-browser.log` `local-loading-no-space-root/600/light` 失败（unexpected workdir row）。T59 原始冷加载证据 `logs/t59-cold-doc.log`、`tmp/t59/t59-cold-doc.json` 与截图保留。
- **定向验证**：`space-member-header.test.tsx` 10/10 passed（`tmp/bug6/t61-green-unit.log`）；布局回归 20 设置 + 96 成员头部用例 PASS（`tmp/bug6/t61-browser-layout.log`）；真实页面冷加载/切换/更新全部检查通过（`tmp/bug6/t61-cold-doc.log`、`tmp/bug6/t61-cold-doc.json`，11 张截图 `tmp/bug6/t61-*.png`）。
- **工程检查**：typecheck、lint、`check:guard-data`、frontend tokens/theme/renderer-bridge、hot-path/scale/perf、packages、`npm run ci`、`check:docs`/`check:current-docs`/release notes 检查通过，日志 `tmp/bug6/t61-*.log`。
- **`pnpm test:changed`**：18/19 通过（`tmp/bug6/t61-test-changed.log`），Desktop 403 文件 / 4584 项通过，仅剩基线 `829fa464a` 既有无关失败 `space-dock-parts.test.tsx:313`「运行绿点常亮，只有待审批黄点低频闪烁」（未混修）。
- **全仓 `pnpm test`**：10 分 49 秒，共 122 包、4 包失败（`tmp/bug6/t61-full-test.log`）：`@actspace/desktop` 仍仅剩基线既有 `space-dock-parts.test.tsx:313`（403 文件 / 4584 项通过，1 failed，4 expected fail，7 skipped）；`@actspace/engine-driver` 外部引擎 15 秒超时（单独复跑 59 passed / 6 skipped 通过，`tmp/bug6/t61-rerun-engine-driver.log`）；`@actspace/harness-repo` `evolution-history.test.ts` 两次 5000ms 超时（单独复跑 184 passed / 1 failed / 2 skipped，仍有一项超时，`tmp/bug6/t61-rerun-harness-repo.log`）；`@actspace/local-entrance` `lifecycle.test.ts` 2 项因临时目录路径为 `/tmp/actspace-…` 而期望工作区临时目录而失败（单独复跑同样失败，`tmp/bug6/t61-rerun-local-entrance.log`）。后三者均为本次未改动的包，失败为环境/超时现象，与 T61 改动无关。
- **未验证**：未在真实 Electron 窗口或真实后端 Space 成员会话中目视验收；Linux 复制按键（`Control+C`）未在 Linux 实测；独立验收由验收成员另行执行。
- **遗留**：无阻塞性遗留。`SpaceDetail` 本机成员仍不含 `workDir`（本轮不改后端），未知独立目录成员加载中或失败时工作目录行隐藏，快照成功后显示真实根。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/session/SpaceSessionView.tsx`
- `apps/desktop/src/renderer/components/space/session/MemberHeader.tsx`
- `apps/desktop/src/renderer/test/space-member-header.test.tsx`
- `apps/desktop/scripts/test-member-settings-layout.mjs`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/releases/feature-release-notes.md`
- `docs/histories/2027-01/20270101-2015-space-member-workdir-wrap.md`

## [2027-01-01 22:32] | T66 返工：修复 #311 Linux 360px 成员目录换行临界布局

### 🤖 Execution Context

- **Agent ID**: `actspace.main` 子成员（前端开发）
- **Base Model**: `deepseek-flash`
- **Runtime**: ActSpace Agent（Space 成员任务 T66，Bug 6 / #311 Linux 返工）

### 📥 User Query

> #311 CI run 53147927283 job 164580355308 仅桌面浏览器 Member settings layout 失败，首个失败 `local-inherit-long/360/light`（`test-member-settings-layout.mjs:347`，标签实宽 43.34375，`path should naturally take its own line`）。先读完整失败几何，检查 `WorkDirMeta` 布局和现行规范；用隔离真实 Chrome 模拟相近字体宽度复现，分清产品回归还是测试假设；检查后续所有矩阵，保持固定 360/480/600/1200 场景与完整路径/复制、对齐、末段、长连续段、按钮无遮挡断言不弱化。若规范要求 360 独占行，修最小布局；若由实际可用空间触发，按独立可用空间、设计最小宽度验证并补临界两侧，不能仅按被测结果反推、不删断言或按平台豁免；验证负对照能抓原始截断，复跑默认/窄字体与相关检查，更新文档/history，并在本地追加提交后线性变基到已 fetch 的主线 `a76def408`（原 3 提交整合树预期 `c0878b298`）。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（WorkDirMeta、真实 Chrome 布局回归）、`docs`

**Key Actions:**

- **路径列设计最小宽度（`WorkDirMeta.tsx`）**：路径 `<b>` 从 `min-w-0 flex-1 min-w-16`（64px）改为 `min-w-24 flex-1`（96px，6rem）。当图标与单行「工作目录 ·」之外的同排剩余空间不足 96px 时，整条路径自然换到下一行并使用整行宽度；96px 足以容纳典型末级目录段（如 `checkout-web` 约 83px），避免在字体度量临界点被挤成 65px 窄列并拆分末级目录。注释补充该设计最小宽度说明。
- **单测类名契约（`space-member-header.test.tsx`）**：路径最小宽度断言从 `min-w-0` 更新为 `min-w-24` 并保留 `flex-1`/字体/可断行断言，不弱化。
- **布局回归临界断言（`test-member-settings-layout.mjs`）**：`readMemberHeaderLayout` 增加独立几何 `inline = { width, gap, labelWidth, available: rowWidth - labelWidth - gap }`；新增 `setHeaderInlineAvailable` 仅按独立标签宽/间距/目标剩余空间设置容器宽度，新增 `assertMemberHeaderBoundary` 在 `MIN_PATH_WIDTH = 96` 两侧（95px 独占行且占满行宽、97px 与标签同行且取剩余宽）校验完整文本、Selection、隔离剪贴板、末段完整、无横溢/裁切/按钮遮挡；覆盖浅深主题。旧 DOM 合成标签补 `lines` 回退，保证原始截断负对照可跑到真实文本/裁切断言。
- **文档同步**：`front-space-V1-界面规范.md` 第 8 节补充「路径列最小宽度 96px，同行剩余空间不足 96px 时整条路径另起一行」；`FRONTEND_VERIFICATION.md` 补充临界两侧（95/97px）说明；`feature-release-notes.md` 补充窗口很窄时整条路径另起一行的用户可见描述。

### 🧠 Design Intent (Why)

- 360px 下同一布局在 macOS 与 Linux Chrome 的差异来自字体度量、按钮宽度带来的可用宽度临界：本机标签 54.94px、行宽 112px 时剩余 51.06px < 64px，路径独自换行；Linux 标签 43.34px、行宽 115px 时剩余 65.66px ≥ 64px，路径与标签同行并被压成 65px，`checkout-web` 被拆成 `checkout-`/`web`。这是产品布局在 360px 窄窗随字体度量退化的真实回归，而非仅测试假设。
- 选择 96px 作为设计最小路径列宽：按可读性/常见末级目录段独立确定，不取失败时的 65.66px 反推；并用独立可用空间构造 95/97px 临界两侧验证，而不是放宽 360px `ownLineAt` 或按平台豁免。负对照用带 `truncate` 的路径验证回归会失败于 `path scrolls horizontally`（原始截断被抓住），修后默认字体与窄字体模拟均通过。

### Unverified & Leftovers（未验证与遗留）

- **红测/对照**：`logs/bug6-ci-53147927283.log` 保留原 #311 失败；隔离真实 Chrome 在修复前以窄标签宽度/列宽模拟复现 `local-inherit-long/360/light` 共享行与末段拆分，完整矩阵 16 项失败（8 个本地长路径场景 × 浅深主题，`tmp/t66/t66-sim-before.log`）；旧 DOM 基线截断负对照失败（`tmp/t66/t66-negative-truncate.log`），带 `truncate` 负对照准确失败于 `path scrolls horizontally`（`tmp/t66/t66-negative-truncate-style.log`）。
- **修复后验证**：真实 Chrome 默认字体布局回归 PASS（含 95/97px 边界，`tmp/t66/t66-layout-after.log`）；窄字体模拟完整矩阵 0 失败且边界 PASS（`tmp/t66/t66-sim-after2.log`）；窄字体 360px 路径独占行、`checkout-web` 完整（`tmp/t66/t66-probe-cisim-after.log`）。
- **重放与最终检查**：本地追加提交后线性重放到主线 `a76def408`；原 3 提交在重放后的整合树与 `git merge-tree` 预检一致（`c0878b298`）。重放后最终布局回归 PASS（`logs/t66-final-layout.log`）、5 文件 104 项相关单测 PASS（`logs/t66-final-related-tests.log`），`lint`、`typecheck`、`check:guard-data`、`check:docs`、`check:current-docs`、`check-notes`、`npm run ci` 通过，`pnpm test:changed` 19/19 通过（3 分 12 秒，`logs/t66-test-changed.log`）。
- **限制**：未在真实 Linux CI 上重跑（本机以真实 Chrome 模拟窄字体度量复现，最终由 #311 CI 验证）；未做真实 Electron 目视或 Linux `Control+C` 复制实测。
- **遗留**：无阻塞性遗留。96px 为布局设计最小宽度，不是响应式断点；真实字体若有更宽末级目录仍由既有 `overflow-wrap:anywhere` 兜底。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/session/WorkDirMeta.tsx`
- `apps/desktop/scripts/test-member-settings-layout.mjs`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/releases/feature-release-notes.md`
- `docs/histories/2027-01/20270101-2015-space-member-workdir-wrap.md`

## [2027-01-01 22:55] | T69 返工：用首选宽度替代强制最小宽度，修正极窄局部溢出与短值多占行

### 🤖 Execution Context

- **Agent ID**: `actspace.main` 子成员（前端开发）
- **Base Model**: `deepseek-flash`
- **Runtime**: ActSpace Agent（Space 成员任务 T69，#311 返工）

### 📥 User Query

> T67/T68 证实 T66 的强制 `min-w-24` 引入两项回归：① 实际 `?mock=space` 的 `agt_doc`（含留下/设置）在 336 CSS px（480 DIP 放大等效）整行可用宽 77px、340/354 为 81/95px 时，96px 最小宽导致 meta/row 局部横溢 19/15/1px；② 短值 `/tmp/app`、默认文案、`/srv/app` 在 480/491 等宽度被 96px 撑宽 meta，模型行被挤到下一行（页头 +21px），产品 400 短路径也被迫另起行。要求 96px 只做长路径换行首选宽度，整行时按可用宽度收缩，短值不预占 96px；优先简单 CSS 内在尺寸方案，不按 JS 量宽/字符数分支；保留 360 Linux 字宽 43.34 原场景、95/97px 边界、复制/前后缀/末级目录与按钮行为，先补失败回归，覆盖含滚动槽等效窄容器与短值模型同行，更新文档/history 后本地追加提交。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（`WorkDirMeta`、真实 Chrome 布局回归、单测类名契约）、`docs`

**Key Actions:**

- **首选宽度与整行收缩（`WorkDirMeta.tsx`）**：路径 `<b>` 由 `min-w-24 flex-1` 改为 `min-w-16 max-w-full grow shrink basis-[calc-size(auto,min(size,96px))]`。`flex-basis` 取内容宽度与 96px 的较小值作为首选宽度：长路径在同行剩余空间不足 96px 时换到下一行，并在独占行内按可用宽度收缩；短路径/默认文案按内容（最低保持旧 64px）排布，不再预占 96px；`max-w-full` 防止极窄行溢出。
- **回归补强（`test-member-settings-layout.mjs`）**：
  - 固定矩阵新增 `meta`/`row` 局部无横溢校验；`local-short`、`local-default` 在 480/600/1200 断言模型行仍与工作目录同行（按矩形垂直重叠与相对位置判断，不硬编码行高）。
  - 新增含 `scrollbar-gutter: stable` 等效容器场景：336/340/354px 长路径校验局部 meta/row/path/文字边界、独占行且按整行宽收缩、无按钮/模型遮挡、复制准确；491px 短路径与默认文案、400px 短路径校验与标签/模型同行及无局部溢出。
  - 既有 360 Linux 字宽模拟、95/97px 独立边界、完整文本/Selection/剪贴板与末级目录断言全部保留。
- **单测与文档**：`space-member-header.test.tsx` 类名断言更新为 `min-w-16`/`max-w-full` 等新契约；同步 `front-space-V1-界面规范.md`、`FRONTEND_VERIFICATION.md`、`feature-release-notes.md`。

### 🧠 Design Intent (Why)

- T66 把 96px 放进 `min-width` 后，换行阈值与最小布局宽度被绑在一起：短路径被撑到 96px 挤掉模型，极窄行（可用 77px）又无法收缩而局部越界。改用 `flex-basis: calc-size(auto, min(size, 96px))` 把 96px 仅作为长路径的弹性首选宽度，`min-width` 回到旧的 64px 并允许收缩；换行仍由独立同行可用空间与 96px 判定，短路径内容不足 96px 时按内容宽度参与布局，避免无谓多占一行。
- 未使用 JS 量宽、字符数分支或平台特判；全部断言基于真实 DOM 矩形与独立几何，不硬编码字体行高。

### Unverified & Leftovers（未验证与遗留）

- **红测**：`tmp/t69/t69-red-layout.log` 在 01509fe4c 上失败于 `local-short/480/light` 模型被挤到下一行；`tmp/t69/t69-red-gutter.log` 失败于 `gutter-long-336/light` meta 局部横溢（scrollWidth 114 / clientWidth 95，即 19px）；`tmp/t69/t69-negative-truncate-style.log` 旧截断负对照仍失败于 `path scrolls horizontally`。
- **修复后浏览器**：`logs/t69-layout.log` 默认字体完整布局矩阵 PASS（含 95/97 边界、gutter 336/340/354 长路径与 491/400 短值/默认）；`tmp/t69/t69-linux-sim.log` 模拟 Linux 字宽（43.34px）浅深色完整矩阵 PASS；`tmp/t69/t69-product.log` / `tmp/t69/t69-product.json` 实际 `?mock=space` 实测 336/340/354 meta/row 局部溢出 0、路径宽=行宽（77/81/95）、无越界/遮挡，491/495/500/505 短 `/srv/app` 页头 99.39、模型 y=114 同行，400 短路径保持同行，复制一致。
- **工程检查**：`space-member-header` 等 4 文件 70 项单测通过（`logs/t69-related-tests.log`）；`lint`、`typecheck`、`check:guard-data`、`check:docs`、`check:current-docs`、`check-notes`、`npm run ci` 通过（`logs/t69-*.log`）；`pnpm test:changed` 19/19 通过，3 分 17 秒（`logs/t69-test-changed.log`）。
- **限制**：真实 Linux CI / Electron / 真实 Linux 剪贴板复制未在本机重跑；`calc-size()` 依赖 Chromium 129+（本仓库 Electron 45 与本次 Chrome 验证通过，其他非 Chromium 浏览器未测）；独立复验待验收执行。
- **遗留**：无阻塞性遗留。极窄 336/340px 下末级 `checkout-web` 因整行仅 77/81px 仍按字符断行（物理宽度不足），354px 起可完整保留；既有断言与 360/480/600/1200 场景均未弱化。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/session/WorkDirMeta.tsx`
- `apps/desktop/scripts/test-member-settings-layout.mjs`
- `apps/desktop/src/renderer/test/space-member-header.test.tsx`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/releases/feature-release-notes.md`
- `docs/histories/2027-01/20270101-2015-space-member-workdir-wrap.md`

## [2027-01-01 23:43] | 修复 PR #311 的双空格路径换行回归测试

### 用户诉求

修复 PR #311 的 CI 失败，交由用户合并。

### 原因与改动

Linux Chrome 在 600px 窗口下把原双空格路径排成一行，文字宽约 281px，触发了要求多行的断言。复用分支工作区中已准备的修复，给样例补两级目录，并检查预期路径确实含有连续空格。保留原来的换行宽度、末级目录、选区和剪贴板断言。产品代码和 CI 配置均未改动。

### 验证与未覆盖

本机 Chrome 的 `test:member-settings-layout` 通过。双空格路径在浅色和深色主题下均为 600px 两行、480px 四行、360px 六行，1200px 保持一行。行数仅记录本机结果。Linux 实际排版由 PR 的浏览器回归检查验证，本次未另跑原生 Electron 验收。

### 涉及文件

- `apps/desktop/scripts/test-member-settings-layout.mjs`
- `docs/FRONTEND_VERIFICATION.md`
