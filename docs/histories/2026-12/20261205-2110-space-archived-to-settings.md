## [2026-12-05 21:10] | Task: 已归档的 Space 从左栏挪到「设置 › 归档」

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话`
- **Base Model**: `claude-opus-5-5`
- **Runtime**: `Claude Code CLI`

### 📥 User Query

> Space 归档的会话不应该在左栏显示（左栏 Space 分区下有「已归档」折叠行）。设置里有归档功能，应该显示到那儿去。不写设计文档和执行计划，直接修，修好提交一个 commit。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（renderer）、Space / 设置页规范

**Key Actions:**

- **左栏**：`SpaceSidebarSection` 只列没归档的 Space，删掉「已归档」折叠行和「只读」徽标；`view-store` 删掉只给折叠行用的 `archivedExpand` / `expandArchived`。
- **设置 › 归档**：导航和页标题「归档会话」改成「归档」，页里两个分组：新的「Space」（`ArchivedSpacesSection`，共用实时 Space 列表，每行「打开」只读查看、「取回」）和原来的「会话」。没有已归档的 Space 时「Space」组不显示。
- **归档之后**：`afterSpaceArchived(nav, spaceId)` 不再展开折叠行，改成离开这个 Space，切到第一个没归档的 Space，没有就去名册（和归档会话时切走一致）；界面状态仍停在协调 Agent 标签，之后从设置里打开时从那里看起。确认框、Space 设置「归档与删除」、toast 文案改成指向「设置 › 归档」。
- **规范**：`front-space-V1-界面规范.md` 第 2、11、12 节和文案表、`front-space-工作台设计.md` 4.2、`front-设置页规范.md` 第 12 节同步。

### 🧠 Design Intent (Why)

归档的意思是「收起来不打扰」，归档会话本来就只在设置里查看和恢复；Space 也这样，左栏只放还在用的。留在原 Space 看着一个左栏里找不到的只读页面会让人迷路，所以归档完直接切走。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只跑了 renderer 单测，没在 Electron 里看「设置 › 归档」的 Space 组和归档后切走的效果。
- **遗留**：无。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/SpaceSidebarSection.tsx`
- `apps/desktop/src/renderer/components/settings/sections/ArchivedSpacesSection.tsx`
- `apps/desktop/src/renderer/components/settings/SettingsPage.tsx`
- `apps/desktop/src/renderer/components/settings/SettingsNav.tsx`
- `apps/desktop/src/renderer/components/space/model/space-flow.ts`
- `apps/desktop/src/renderer/components/space/model/view-store.ts`
- `apps/desktop/src/renderer/components/space/dialogs/ArchiveSpaceDialog.tsx`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/design-docs/frontend/front-设置页规范.md`
