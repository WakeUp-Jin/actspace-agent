## [2026-12-26 20:13] | Task: 设置页改成扁平样式（第二阶段：Agent 服务器、自进化和其余页面）

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（macOS VM）`

### 📥 User Query

> 第一阶段（基础件和模型页）看过草稿 PR 后：直接接着做第二阶段，全部做完一起审。仍然只交一个 PR，一个功能一个 commit。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（renderer 的设置页）、`docs/design-docs`、`docs/exec-plans`、`docs/releases`

**Key Actions:**

- **Agent 服务器**：角色标签改成中性的「手」「Agent」，不带图标、不分色；连接方式写进副行文字。移除确认、出错原因、模型编辑区、连接结果都去掉底色和边框，直接接在那一行下面并和名字左对齐。模型编辑区的字段用「左标签、右控件」的行（`hosts/host-form.tsx`）。添加服务器的步骤编号改成弱色数字，命令块改成跟随主题的浅灰底。
- **自进化**：评估环境的三张卡片改成三行单选（`EnvironmentCards` 改名 `EnvironmentRows`，`cardFoot` / `cardAction` 改名 `environmentFoot` / `environmentAction`）。「数据集」从「评估」里拆成单独一组，最后一行「添加数据集」点了才出输入框。「评估环境」的标题换成和别的分组一样的小标题。
- **其余页面**：渠道页底部说明从灰底块改成一行弱色小字；渠道表单的「高级设置」去掉左侧竖线，按群 / 按仓库指定从带边框的列表改成分隔线行加安静下拉。搜索页保存失败的提示原来没有样式，补上。安静数字输入框去掉上下箭头的占位，「通用」页的温度、最大输出 Token 和别的行右对齐。
- **视觉基线**：`settings` 场景浅色、深色两张基线用 CI 的 `visual-diff` 产物换掉（基线只认 Linux x64）；其余场景没有变化。
- **文档**：设置页规范第 9 节和 12b 节、V2-03 第 3.7 节、V1-07 渠道第 7.1 节跟着改；更新日志加一条；执行计划做完删除，「参照已知模型填」的遗留登记到技术债表。

### 🧠 Design Intent (Why)

第一阶段把分组的容器去掉以后，Agent 服务器和自进化两页自己画的盒子（红色确认条、浅底编辑区、深色命令块、三张卡片）成了页面上仅剩的框，和别的页面不是一个样子。这一阶段把它们换成同一套写法：内容接在行下面，靠缩进和细线分层，状态靠文字颜色。

工具、搜索、外观、归档、资源占用、更新这几页跟着基础件已经是新样子，逐页截图看过后只改了上面列的几处。使用统计和 Harness 统计是数据看板，图表各占一张卡片，按[统计页规范](../../design-docs/frontend/front-统计页规范.md)走，这次没有动。渠道的接入表单是标签在上、输入框在下的普通表单，也保留。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 只在浏览器 mock 里看了浅色、深色和 480px（`?mock=hands`、`?mock=harness-evolution&view=settings`、`?mock=space&pushes=off`、`?mock=empty`），没在 Electron 里看过。真实服务器的配对、SSH 隧道、远程模型写入，真实的 Harbor 安装和云端环境连接，都只能在 Electron 下验。
  - 添加服务器的「配对中」和各种失败分支在 mock 里一闪而过，没有逐个截图；对应的 vitest 用例都通过。
  - 本机有 4 个 renderer 测试文件因为 `@actspace/session-journal` 等工作区包没构建而加载失败；`test:a11y` 的 `long-session-480` 两个场景在这台 macOS 上超基线。两者在 `main` 上同样如此，和这次改动无关。
- **遗留**：
  - 「参照已知模型填」只能列出各连接里已有的目录模型，已登记到[技术债表](../../exec-plans/tech-debt-tracker.md#模型连接与计量)。
  - 窄屏下服务器行的副行换行时，分隔点会留在行尾，没有处理。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/settings/hosts/`（`host-form.tsx` 新增，其余改写）、`HostConnectionsSettings.tsx`
- `apps/desktop/src/renderer/components/settings/evolution/`（`EnvironmentCards.tsx` 改名 `EnvironmentRows.tsx`，`EvolutionSettings.tsx`、`DatasetGroup.tsx`、`evolution-settings-model.ts`）
- `apps/desktop/src/renderer/components/settings/channels/ChannelsPage.tsx`、`ChannelForm.tsx`、`ChannelRoutes.tsx`
- `apps/desktop/src/renderer/components/settings/SearchSettings.tsx`、`SettingsPrimitives.tsx`
- `apps/desktop/src/renderer/assets/environment-marks/README.md`
- `apps/desktop/src/renderer/test/host-settings-hands.test.tsx`、`evolution-settings.test.tsx`、`evolution-settings-model.test.ts`
- `apps/desktop/scripts/visual-baseline/settings-light.png`、`settings-dark.png`
- `docs/design-docs/frontend/front-设置页规范.md`
- `docs/design-docs/自进化的方案设计/V2-03-Harness自进化页与接口.md`、`docs/design-docs/多智能体协作/agent-space-V1-07-渠道.md`
- `docs/releases/feature-release-notes.md`
- `docs/exec-plans/tech-debt-tracker.md`、`docs/exec-plans/README.md`，删除 `docs/exec-plans/active/settings-flat-redesign.md`
