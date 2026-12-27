## [2026-12-27 16:20] | Task: 扩展页和 Harness 自进化页对齐设置页样式

### 🤖 Execution Context

- **Agent ID**: `Claude Code`
- **Base Model**: `Claude Sonnet 5.6`
- **Runtime**: `本机 CLI（worktree feat/settings-style-alignment）`

### 📥 User Query

> 设置页改版后的效果很好。扩展页（插件、Skills、MCP）和 Harness 自进化页希望和设置页对齐。先看 HTML 对比稿，确认后改代码。

### 🛠 Changes Overview

- 扩展页改用设置页的页面壳和分组：标题、分段切换、浅底搜索框；插件、Skills、MCP 都是无外框的分组和细线行；行下的系统权限、英语学习、脚本运行时面板去掉盒子。
- 自进化页的运行状态、待审核、处理中、历史改成同样的分组；胶囊按钮改为默认形状；页面列宽与设置页一致。
- 去掉分组说明句、「插件 · N」、「N 条等你决定」副标题（改为分组标题后的数量）和提醒末尾的说明句。
- 插件页的回退提示保留浅红底，等待类提示只保留警示色文字。
- 扩展页规范、V2-03 页面规范同步；两份基线收紧。

### 🧠 Design Intent (Why)

这几页是列表和开关，和设置页是同一类界面。Agent 名册是挑对象的卡片墙，两个统计页是数据看板，保持原样。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：用隔离数据目录启动本分支的 Electron 应用截图看过浅色、深色和 900 宽窄窗口：插件列表、系统权限面板、脚本运行时面板、有数据的 Skills 行、MCP、自进化页与历史页（两页为空数据）。验收中修掉了系统权限面板底部的双分隔线。
- **未验证**：自进化页有数据时的样子和详情页只在浏览器 mock 里看过；英语学习设置面板要开启插件并重启后才出现，没有截图。
- **遗留**：无。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/extensions/`
- `apps/desktop/src/renderer/components/harness-evolution/`
- `apps/desktop/src/renderer/components/settings/SettingsPrimitives.tsx`
- `apps/desktop/src/renderer/test/`
- `docs/design-docs/`
- `scripts/native-button-baseline.json`、`scripts/spacing-literal-baseline.json`
