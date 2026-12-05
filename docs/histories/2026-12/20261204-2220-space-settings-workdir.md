## [2026-12-04 22:20] | Task: Space 验收后的修复（设置页布局、工作目录选择器）

### 🤖 Execution Context

- **Agent ID**: `主会话（Claude Opus 5.5）定位和定方案，两个 Sonnet worker 实现`
- **Base Model**: `Claude Opus 5.5、Claude Sonnet 5.5`
- **Runtime**: `Claude Agent SDK，分支 fix/multe-self-imporve-harness`

### 📥 User Query

> 创建 Space 的时候不能选择文件夹，要能选一个文件夹作为 Space 路径，也可以新建；Space 设置页里外两个框、返回按钮那里不和谐。

### 🛠 Changes Overview

**Scope:** `apps/desktop/src/renderer/components/space/{settings,dialogs}`、`space/space`（输入校验）、Space V1 界面规范第 4、11 节、V1-03

**Key Actions:**

- **设置页布局**（commit 86a3e232）：返回放进标题栏面包屑「← 头像 名字 › 设置」（`SpaceSettingsCrumb`），去掉页面里的返回行和重复的「Space 设置」小标题，导航和内容左对齐。
- **工作目录选择器**：`WorkDirPicker` 用在新建 Space 弹窗和设置「基本」，菜单和输入框旁的工作区菜单一样（最近使用 / 使用已有文件夹… / 新建文件夹），复用现有 IPC；不选 = 默认工作区（不传 `workDir`），去掉 `new-project`；旧数据里的相对路径显示警告。
- **输入区对齐**：Space 的审批托盘、胶囊行外层被套了两次 32px 缩进，比输入框窄一截；改成和输入框同宽，胶囊行和状态行都缩进 12px 对齐，胶囊行和输入框之间留 10px。
- **右栏「动态」行**：左栏上面短名「谁 → 谁」、下面头像对，中间一段正文（最多两行），右边时间；悬停在右上角出「对话」或「看板」入口，去掉「展开」。发给全部画成一个「全部」图块并带「通知」标签；加入只画新成员头像；派活和任务更新的任务号单独成小块；等你决定的接收者写成「你」；外部消息不再挂「外部」标签。后端结果消息的预览改用成员最后的回复，不再是「成员 X 做完了一轮……」模板（只对新消息生效）。用户在 `space-activity-feed-demo.html` 里选了丙。
- **新建会话首页**：用户在 `new-session-home-demo.html` 里选了「甲 · 输入框为主」。去掉单选列表（它和输入框被横排成两栏），改成居中一列：标题块「和 {名字 ⌄} 开始」→ 运行目标行 → 输入框；Agent 选择器放在运行目标行最前，和标题里的名字按钮共用一个菜单（`NewSessionHero`、`NewSessionAgentChip`，`RunTargetRow` 加 `leading` 槽，`Composer` 加 `initialLeading`）。
- **后端校验**：`SpaceManager.create/update` 拒绝非绝对路径的 `workDir`；只校验输入，旧数据照常读出。

### 🧠 Design Intent (Why)

原来工作目录是自由文本，默认 `new-project`，相对路径原样存下，落在哪里说不清。布局和交互在 demo（`space-settings-workdir-demo.html`）里由用户选定 B 方案和选择器。

### 📝 Notes

- 选择器登记新工作区后，左栏工作区列表要到下次刷新才出现（刷新函数只在 `App.tsx`，没有事件可触发）。
- 「每条消息末尾布局验收蓝鲸731」是开发版数据目录 `~/.actspace-dev/AGENTS.md` 里的验收残留，不是代码问题，已改名备份。
- 已存的旧结果消息预览还是模板文字，新消息才是成员回复。
- 还没在 Electron 里看过；三个 demo（`space-settings-workdir-demo.html`、`space-activity-feed-demo.html`、`new-session-home-demo.html`）在用户确认后删除。
