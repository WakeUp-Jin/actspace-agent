## [2027-01-01 12:03] | 成员设置弹窗的配置标签不折行

### 🤖 Execution Context

前端开发（DeepSeek），DeepSeek，Space 任务 T3，独立 worktree `fix/member-settings-config-label`。

### 📥 User Query

> 成员设置弹窗的「配置」区块左列太窄，「context 文件」被拆成「context 文」和「件」两行，右侧还有空白。两个标签都保持单行，两行的值从同一位置开始，不挤压右侧内容，弹窗整体宽度不因此变宽。

### 🛠 Changes Overview

- `MemberSettingsDialog` 的 `ConfigSummary` 从两行 flex 改成两行共用的 grid：`grid-cols-[max-content_minmax(0,1fr)]`，列间距沿用原来的 `gap-x-1.5`、行间距 `gap-y-2`。
- 两个标签去掉写死的 `w-16`，改为 `whitespace-nowrap`；列宽按最长的「context 文件」取 max-content，两行共用这一列，值从同一列起点开始。
- 值（徽标和 context 文件名）包进 `flex min-w-0 flex-wrap items-center gap-1.5` 的单元格，在自己的列里换行，不撑宽标签列或溢出右侧。
- 新增 `apps/desktop/src/renderer/test/space-member-settings-config.test.tsx`，锁住标签不折行、不写死宽度、两行的值同列同起点、值列可换行。

### 🧠 Design Intent (Why)

原来的 `w-16` 是 64px，而 12px 的「context 文件」实测需要 70px，所以标签在固定宽度里自己折行；右侧其实还有大量空间。用 `max-content` 的标签列按内容取宽，既不用写死更宽的固定值，也不改变弹窗的 `md` 宽度（460px），两行仍然值对齐。名册详情 `AgentDetailView` 用的是 88px 固定列的 grid，浏览器实测两个标签都是单行（标签宽 88px，值从同一起点开始），没有同样的问题，因此未改。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只在浏览器 renderer mock（`?mock=space&pushes=off`）里量了浅色 1280、深色 1280 和 480px 窄窗下弹窗的标签行数、值起点和弹窗宽度，未在 Electron 窗口里目视验收；截图比对与 axe 检查的场景不包含这个弹窗，未运行 `test:visual` / `test:a11y`。
- **遗留**：无。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/dialogs/MemberSettingsDialog.tsx`
- `apps/desktop/src/renderer/test/space-member-settings-config.test.tsx`
