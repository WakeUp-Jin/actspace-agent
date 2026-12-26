## [2026-12-26 19:00] | Task: Space 右栏面板可开关，修分隔条黄框

### 🤖 Execution Context

- Agent ID 为 Claude Code
- Base Model 为 Claude Opus 5.6
- Runtime 为本地 Claude Code CLI

### 📥 User Query

> Space 右栏「+」里的 Review、文件、子 Agent 没有意义，只有上下文有用。成员、看板、库、动态、统计应该只是默认显示，用户能自己关、从「+」里加；Space 和普通会话的右栏应该有不同的标签。另外第一次拖右栏分隔条会冒出黄色边框。

### 🛠 Changes Overview

- 「+」菜单和启动页改为成员、看板、库、动态、统计、上下文，两处用同一份清单（`panel-meta.ts`）。
- 五个 Space 面板都能关闭和重新打开。开着哪些、什么顺序存在本机，所有 Space 共用。全部关掉时显示启动页。
- Space 右栏去掉 Review 面板。「文件」「子 Agent」不再列在菜单里，点 Markdown 文件和子 Agent 卡片时仍会打开。
- 去掉标签条的 `fixed` 选项，已没有不能关的标签。
- 分隔条不再显示浏览器自带的焦点框，鼠标拖动后也不残留键盘焦点样式。键盘聚焦时仍由中间的线变色表示。

### 🧠 Design Intent (Why)

- 面板开关是用户对整个 Space 界面的偏好。按 Space 加成员标签各记一份，关掉的面板会在每个成员标签里重新出现，所以共用一份。
- 分隔条按下时由代码聚焦，为的是点完能直接按方向键。浏览器有时把代码聚焦当成键盘聚焦，画出系统强调色的焦点框，强调色是黄色时就是黄框。

### 验证

- 类型检查、lint、文档和前端 token 检查通过。桌面渲染端测试全量跑了两遍，每遍各有一个用例失败（`space-file-preview`、`markdown-editor-shell`，不是同一个），单独复跑都通过。
- 真实 Chrome 的 mock Space 场景：先按键盘再拖分隔条，没有焦点框；逐个关闭标签、从启动页加回、刷新后保留选择，均正常。

### Unverified & Leftovers（未验证与遗留）

- 未在真实 Electron 窗口里看过，由用户验收。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/SpaceRightPanel.tsx`
- `apps/desktop/src/renderer/components/space/model/view-store.ts`
- `apps/desktop/src/renderer/components/space/panel/panel-meta.ts`
- `apps/desktop/src/renderer/components/SplitView.tsx`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
