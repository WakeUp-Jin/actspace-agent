## [2026-12-26 19:44] | Task: 设置页改成扁平样式（第一阶段：基础件和模型页）

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（macOS VM）`

### 📥 User Query

> 对现在的设置页不满意，想重新设计，偏好 Claude Code 和 Cursor 那种感觉，关键是模型层、尤其是自定义模型的设计。确认草图后要求：只交一个 PR，一个功能一个 commit，可以分阶段，先做基础页和模型页。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（renderer 的设置页）、`docs/design-docs/frontend`、`scripts`（两份基线收紧）

**Key Actions:**

- **基础件**：`SettingGroup` 不再画容器，只有一行小标题和行间细线；行高 48px（紧凑 40px），标题改常规字重。`Select`、`SettingsSelect`、`MultiSelect`、`SettingsInput` 加 `quiet`，行尾控件平时是一段文字，悬停才有底色；`Stepper` 去掉描边。整行可点的行，悬停底色比行左右各宽 8px。窄屏下控件留在行尾，放不下才换行。
- **模型首页**：「用途」改名「默认模型」，「模型连接」改名「连接」。连接行写域名、模型数和「N 个缺上下文」。「通用」页跳过来的那一行跟着改名。
- **连接详情**：模型从卡片改成一行一个的表（上下文、输入价、输出价），属性在行下就地展开，只有一级。上下文长度给四个常用值加「自定义」。目录里没有的模型在展开处给一条提示，可以参照各连接里已有的目录模型填。Key 平时是静态文字，点「替换」才出现输入框。价格倍率并进「连接」组，移除模型收进展开区。删掉 `ModelCard.tsx`。
- **添加连接**：自定义放最前并带说明，官方和聚合平台两列排开。填写页用安静输入框，代理收在最后一行。
- **规范**：设置页规范第 2、5 节，组件规范第 6 节和 `Select` 一行，视觉 token 规范的行高和分组定义。其他文档里的「模型 › 用途」改成「模型 › 默认模型」。

### 🧠 Design Intent (Why)

原来每个分组是一个带描边的圆角盒子，模型卡片又是盒子里的盒子，展开后还有「显示更多」一层，页面上到处是框。对标 Claude Code 和 Cursor：分组只靠小标题和细线，带描边的只剩按钮和正在输入的输入框。模型改成表以后，上下文和价格不用展开就能比；自定义模型最常缺的是上下文长度，所以把它放在属性第一行并给常用值。

整件事只开一个 PR、一个功能一个 commit，是用户的要求。计划在 `docs/exec-plans/active/settings-flat-redesign.md`，其余页面（工具、搜索、Agent 服务器、自进化、外观、渠道、归档、资源占用、更新、统计）在同一个分支上接着做。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 只在浏览器 mock（`?mock=empty`）里看了浅色、深色和 480px，没在 Electron 里看过；真实 Key、真实探测、余额这些只能在 Electron 下验。
  - 悬停、聚焦和展开收起的动效只粗看过截图，没有逐个交互过一遍。
  - `settings` 场景的视觉基线还没更新，要等 CI 的 `visual-diff` 产物（只能在 Linux x64 上生成）。
  - 本机有 4 个 renderer 测试文件因为 `@actspace/session-journal` 等工作区包没构建而加载失败，和这次改动无关，没有处理。
  - `test:a11y` 里 `settings` 场景通过；`long-session-480` 两个场景在这台 macOS 上报 `scrollable-region-focusable` 超基线，`main` 上同样如此，和这次改动无关。
- **遗留**：
  - 「参照已知模型填」只能列出各连接里已经有的目录模型，因为 renderer 没有读整份目录的接口。要列全得加一个接口，记在执行计划的决策记录里，等后面几个阶段一起定。
  - 其余设置页还没按新样子逐页过，目前只是跟着基础件变了外观，见执行计划的 F–I。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/ui/Select.tsx`
- `apps/desktop/src/renderer/components/settings/SettingsPrimitives.tsx`
- `apps/desktop/src/renderer/components/settings/ProviderLogo.tsx`
- `apps/desktop/src/renderer/components/settings/models/`（`ModelTable.tsx`、`ModelProps.tsx`、`ConnectionForm.tsx` 新增，`ModelCard.tsx` 删除，其余改写）
- `apps/desktop/src/renderer/components/settings/sections/`、`hosts/`、`evolution/HarborGroup.tsx`、`resources/ResourceUsageSection.tsx`、`ShortcutSettings.tsx`、`HostConnectionsSettings.tsx`（跟着基础件对齐内边距、行尾控件改 `quiet`）
- `apps/desktop/src/renderer/components/sidebar/SessionSearch.tsx`
- `apps/desktop/src/renderer/styles/base.css`
- `apps/desktop/src/renderer/test/model-settings.test.tsx`、`model-view.test.ts`、`settings-page.test.tsx`
- `docs/design-docs/frontend/front-设置页规范.md`、`front-组件与交互模式规范.md`、`front-视觉token规范.md`、`front-聊天输入框规范.md`
- `docs/design-docs/execution-safety/agent-tool-permission-model.md`、`docs/design-docs/collaboration/agent-subagent-runtime.md`
- `docs/exec-plans/active/settings-flat-redesign.md`、`docs/exec-plans/README.md`
- `scripts/native-button-baseline.json`、`scripts/spacing-literal-baseline.json`
