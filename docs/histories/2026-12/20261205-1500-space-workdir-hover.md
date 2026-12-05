## [2026-12-05 15:00] | Task: Space 输入区去掉工作目录，左栏 Space 行加悬停提示

### 🤖 Execution Context

- **Agent ID**: `space-hover`
- **Base Model**: `Claude Opus 5.5`
- **Runtime**: `Claude Code`

### 📥 User Query

> 去掉 Space 输入框状态行里的工作目录（成员头部的「工作目录 · …」保留）；左栏 Space 行加悬停提示，和会话行一样：第一行 Space 名，第二行完整工作目录；没设置目录时显示实际使用的默认工作区路径。

### 🛠 Changes Overview

**Scope:** `@actspace/shared`、`@actspace/space`、桌面端渲染层、Space 设计文档。

**Key Actions:**

- **状态行**：`SpaceStatusRow` 去掉文件夹图标、路径和 `workDir` 属性，只剩「本机」、权限、上下文环；`SpaceDock` 同步。
- **悬停提示**：新增 `RowTooltipContent`（名字加完整路径），`SessionRow` 与 `SpaceRow` 共用，Space 行 350ms 延迟、右侧弹出。
- **数据**：`SpaceSummary` 新增可选 `workDir`；`SpaceManager` 摘要里取 `record.workDir ?? defaultWorkDir`，插件把 Host 的 `workspaceRoot` 作为 `defaultWorkDir` 传入。改目录走 `#save`，本来就推 `updated`，提示随之更新。mock 摘要同步。
- **测试与文档**：列表状态、左栏悬停（鼠标、键盘）、状态行三组测试；界面规范第 2、9 节、工作台设计 D31、`packages/space/space/README.md` 同步。

### 🧠 Design Intent (Why)

状态行里的路径占地方又和成员头部重复，目录只在需要时看更干净；悬停提示沿用会话行的外观，路径由 Host 在摘要里算好，渲染层不自己猜默认工作区。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：真实 Electron 里悬停 Space 行的位置与窄窗表现、默认工作区路径是否与会话实际使用的一致（沿用 Host 的 `workspaceRoot`，与 `workspace()` 回退一致）。
- **遗留**：无。Worker 在独立工作树时提示仍显示 Space 目录，不显示各自的工作树。

### 📁 Files Modified

- `packages/util/shared/src/space/space.ts`
- `packages/space/space/src/service.ts`
- `packages/space/space/src/plugin.ts`
- `packages/space/space/src/test/helpers.ts`
- `packages/space/space/src/test/list-state.test.ts`
- `packages/space/space/README.md`
- `apps/desktop/src/renderer/components/sidebar/RowTooltipContent.tsx`
- `apps/desktop/src/renderer/components/sidebar/SessionRow.tsx`
- `apps/desktop/src/renderer/components/space/SpaceSidebarSection.tsx`
- `apps/desktop/src/renderer/components/space/session/SpaceStatusRow.tsx`
- `apps/desktop/src/renderer/components/space/session/SpaceDock.tsx`
- `apps/desktop/src/renderer/mock/space-store.ts`
- `apps/desktop/src/renderer/test/space-sidebar-section.test.tsx`
- `apps/desktop/src/renderer/test/space-status-row.test.tsx`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
- `docs/design-docs/多智能体协作/front-space-工作台设计.md`
