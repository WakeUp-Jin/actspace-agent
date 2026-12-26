## [2026-12-26 21:05] | Task: 设置页扁平样式在真实 Electron 里验收，修掉看到的问题

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（macOS VM）`

### 📥 User Query

> 现在已经是 Mac 系统了，把应用启动起来，在真实场景下验收一下这个设置，看看有什么问题。有样式或功能上的问题，直接改。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（renderer 的设置页）、`packages/llm/llm-service`、`docs/design-docs`、`docs/exec-plans`、`docs/releases`

**怎么验的：** `ACTSPACE_INSPECT_MAIN=9229 pnpm dev:log` 启动桌面端，用 Playwright 通过 CDP（`http://127.0.0.1:9230`）接上真实的 Electron 窗口，逐页点、填、截图、量尺寸；浅色和深色各走一遍。模型页接的是本机起的一个假中转（`127.0.0.1:8787`，返回 6 个模型，其中有目录里没有的和 ID 很长的）。改完设置后退出重启，确认默认模型、倍率、改名都落了盘。

**Key Actions（前两阶段的 mock 里看不出来的问题）:**

- **管理 Key 出现在中转上**（`model-connections.ts`，原有问题）：没有专属 provider 的模板内部也记成 `openrouter`，连接视图按 `providerId` 判断，自定义中转和多数官方连接的详情里都多出一行「管理 Key」。改成按模板的余额能力（`template.balance`）判断，写入同样拦住。技术债表里对应的那半条删掉。
- **长模型名挤歪模型表**（`ModelTable.tsx`、`FetchModelsDialog.tsx`）：很长的模型 ID 把数值列和「已添加」推出去，弹窗撑出横向滚动条。先截 API 模型 ID，再截显示名称。弹窗候选全都已添加时，底部不再写「还没选」。
- **同一个模型两处上下文不一样**（`model-view.ts`）：表里 131072 写 131K，展开后的输入框写 128K。1024 的整数倍统一按 1024 写。
- **参照已知模型填把名字也换了**（`ModelTable.tsx`、`ModelProps.tsx`、`model-view.ts`）：本地的 qwen 微调参照 Claude Sonnet 4.5 后，表里、默认模型下拉里都成了第二个「Claude Sonnet 4.5」，图标也跟着变。现在参照时把模型自己的名字写进覆盖里，家族图标先按自己的 ID 认；「不按 X 填」一并还原。
- **切页时内容列横跳**（`SettingsPage.tsx`）：系统「始终显示滚动条」时，一屏放得下的页和要滚动的页之间差半个滚动条宽。内容区两侧都留滚动条的位置。
- **资源占用三栏贴着分隔线**（`ResourceUsageSection.tsx`）：去掉卡片后文字和折线直接贴在栏间细线上，栏内左右补回 16px。

### 🧠 Design Intent (Why)

前两阶段只在浏览器 mock 里看过。mock 的数据是挑过的：名字都短，目录里都有，页面都差不多长，滚动条是浮层式的。真实环境里这几个假设都不成立，上面六处都是接上真数据、真窗口后才露出来的。

「参照已知模型填」保留名字，而「按 X 填」（目录里有近似项）不保留：近似项是同一个模型的另一个版本，名字跟着目录走是对的；参照的是另一个模型，只借数值。

### Unverified & Leftovers（未验证与遗留）

- **在真实 Electron 里看过的**：通用、外观、模型（首页、添加连接两页、连接详情、获取可用模型、按 ID 添加、改属性、参照填、移除与撤销、默认模型下拉）、工具、搜索与网页读取、Agent 服务器（添加表单、SSH 主机、复制命令、连接码校验报错）、渠道（列表、飞书和 GitHub 的接入表单）、自进化（高级设置、添加数据集、每道题做几次）、归档、资源占用、更新；浅色、深色；窗口 1280 和 780 宽。
- **未验证**：
  - 模型页只接了本机的假中转，没有用真实服务商的 Key 走过连通、余额和 OpenRouter 的管理 Key；管理 Key 的修复靠 `model-connections.test.ts` 的新用例。
  - 这台机器上没有可配对的 Agent 服务器、没有 Docker 和 Harbor、没有渠道凭据：真实配对和 SSH 隧道、评估环境的「已连接」状态、渠道保存后的列表，都只看到了空状态和表单。
- **视觉基线**：内容区两侧留滚动条位置后，CI 上 `settings` 浅色差 39 个像素、深色差 81 个，颜色最多差 2 级（满 255），都在开关和分段控件的右边缘，肉眼看不出。看过差异图后用 CI 的 `visual-diff` 产物换掉这两张。同一次 CI 里 `turn-deliverables` 两张也不一样，那是 `main` 上把收起行改成「过程 · N 步」后没换基线，`main` 自己的 CI 同样失败，这里没有动。
- **遗留**：
  - 窗口 `<= 820px` 时顶部的导航横条会露出一条横向滚动条（接鼠标时）。这是原来就有的行为，这次没有动。
  - 第二阶段记的「窄屏下服务器行副行换行时分隔点留在行尾」仍在。

### 📁 Files Modified

- `packages/llm/llm-service/src/model-connections.ts`、`src/test/model-connections.test.ts`
- `apps/desktop/src/renderer/components/settings/models/ModelTable.tsx`、`ModelProps.tsx`、`FetchModelsDialog.tsx`、`model-view.ts`
- `apps/desktop/src/renderer/components/settings/SettingsPage.tsx`、`resources/ResourceUsageSection.tsx`
- `apps/desktop/src/renderer/test/model-settings.test.tsx`、`model-view.test.ts`
- `apps/desktop/scripts/visual-baseline/settings-light.png`、`settings-dark.png`
- `docs/design-docs/frontend/front-设置页规范.md`、`front-资源监控规范.md`
- `docs/exec-plans/tech-debt-tracker.md`、`docs/releases/feature-release-notes.md`
