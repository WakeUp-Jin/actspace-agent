## [2026-12-25 13:30] | Task: 修复 Space 里点文件没有反应

### 🤖 Execution Context

- **Agent ID**: `Claude Code 子智能体`
- **Base Model**: `claude-sonnet-5-6`
- **Runtime**: `Claude Agent SDK`

### 📥 User Query

> 在 Space 里点协调者或成员回复中的图片交付卡片没有反应。图片、Markdown、回复里的文件名等都应在 Space 右栏打开，和普通会话的右栏互不影响。

### 🛠 Changes Overview

**Scope:** `apps/desktop` renderer

**Key Actions:**

- **右栏状态改为 store**: `RightPanelContext` 的状态搬进 `createRightPanelStore`，普通会话行为不变。
- **Space 每个标签一套**: `space-right-panel.ts` 建每个 Space 标签的右栏内容，`SpaceFileScope` 在对话区和右栏换上这个标签的右栏、执行根、当前会话和附件。
- **Space 右栏**: 增加可关的图片 / 文本 / 本轮改动预览标签、离开草稿确认、文档面板宽度与展开。
- **补接入口**: 图片附件预览、子 Agent 卡片。
- **mock**: `?mock=space&deliverables=on` 多出带交付卡片的回合。

### 🧠 Design Intent (Why)

根因是对话里的组件写进普通会话的右栏状态，而 Space 页面渲染另一套右栏，读不到。让组件继续用同一个打开入口，由 Provider 决定写到哪一套，不在各组件里判断是不是 Space。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：Electron 真实会话里已验过交付卡、回复文件名、用户图片和右栏隔离。没有在真实远端成员上验过。
- **遗留**（原有行为，这次没改）：Space 文档面板不在每轮结束时复查文件，「本会话改过」没有数据；后台任务在 Space 没有面板。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/right-panel/RightPanelContext.tsx`
- `apps/desktop/src/renderer/components/space/model/space-right-panel.ts`
- `apps/desktop/src/renderer/components/space/session/SpaceFileScope.tsx`
- `apps/desktop/src/renderer/components/space/session/SpaceTurn.tsx`
- `apps/desktop/src/renderer/components/space/SpaceRightPanel.tsx`
