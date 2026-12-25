## [2026-12-25 12:59] | Task: 工作目录选择器里能看到完整路径

### 🤖 Execution Context

- **Agent ID**: `Claude Code 子智能体`
- **Base Model**: `claude-sonnet-5-6`
- **Runtime**: `Claude Agent SDK`

### 📥 User Query

> 「新建 Space」弹窗的工作目录选择器里长路径被截断，看不到完整路径。

### 🛠 Changes Overview

**Scope:** `apps/desktop` renderer

**Key Actions:**

- **完整路径提示**: 工作目录选择器和运行目标行工作区菜单的「最近使用」各行，悬浮或键盘移到时显示完整路径；选择器触发按钮用同一种提示，去掉原生 `title`。
- **中段省略**: 路径放不下时省略中间、保留开头和末级目录，纯 CSS 三段收缩。
- **下拉宽度**: 选择器下拉与触发按钮同宽。

### 🧠 Design Intent (Why)

- 省略不量布局，靠 flex 收缩权重决定先缩哪段；另放一份完整路径给读屏和复制。
- 菜单把指针移动和键盘上下都变成行焦点，提示只按焦点计时。打开时量一次菜单位置，放到侧面；窄窗口放到整个菜单上方或下方，避免盖住别的行。
- 提示打开时 Esc 先到提示这一层，所以同时关掉菜单，仍是按一次关菜单。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：Electron 里已实机验过（新建 Space、普通会话、Space 设置三处，鼠标和键盘）。没用真实读屏软件和 Windows 看过。
- **遗留**：远端 Host 的工作区菜单仍是尾部截断，不在本次范围。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/ui/PathText.tsx`
- `apps/desktop/src/renderer/components/ui/PathTooltip.tsx`
- `apps/desktop/src/renderer/components/space/dialogs/WorkDirPicker.tsx`
- `apps/desktop/src/renderer/components/composer/RunTargetRow.tsx`
- `apps/desktop/src/renderer/test/path-tooltip.test.tsx`
- `apps/desktop/src/renderer/test/run-target-row.test.tsx`
- `apps/desktop/src/renderer/test/work-dir-picker.test.tsx`
