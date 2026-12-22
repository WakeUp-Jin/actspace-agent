## [2026-12-21 17:40] | Task: 基础组件补 Checkbox 和 Switch，统一现有的几种写法

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 前端审计后续项：补 Checkbox 和 Switch 两个基础组件，统一现有的三种写法。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（renderer 基础组件、设置页、扩展页、Space 设置、模型菜单、右侧面板、工作区控件）、`scripts`（前端 token 检查）、`docs`

**Key Actions:**

- **`ui/Switch`**：设置页的 `Toggle` 原样搬到 `components/ui/Switch.tsx`，`SettingsPrimitives.tsx` 里的删掉。19 个文件的 28 处改用它，属性不变。有意改的只有键盘焦点的外观：原来是 30% 透明的环，改成 2px `focus-ring` 实线轮廓。
- **模型菜单的 Thinking 改用 `Switch`**：原来是藏起来的复选框加自己画的轨道。整行仍是 `<label>`，点「Thinking」几个字也切换。
- **`ui/Checkbox`**：原生 `<input type="checkbox">` 透明地盖在 14px 的方块上，方块是 `CheckMark`（从 `settings/models/model-fields.tsx` 搬来）。提交弹层的「包含未暂存的变更」和后台任务输出卡的「跟随最新」改用它。模型能力的勾选 chip 和「获取可用模型」对话框继续用 `CheckMark` 画方块，改成从 `ui/Checkbox` 导入。
- **勾从 10px 改成 12px**：10px 时线宽 0.83px，在 1 倍屏上发虚；12px 正好 1px，也回到了图标尺寸的档位上。chip 和拉取对话框里的勾跟着变。
- **`check:frontend-tokens` 加两条**：`type="checkbox"` 和 `role="switch"` 只能写在 `components/ui/`（web 是 `ui/`）。现在没有例外。原生按钮基线和间距任意值基线各收紧一处。
- **规范**：组件规范新增第 11 节（选哪个、名称、键盘、外观、对标），开发清单第 3 节加一行；其它规范里的 `Toggle` 改成 `Switch`。

### 🧠 Design Intent (Why)

改之前有三种开关和复选框的写法，行为各不相同。在 Chrome 里量到的：

- 设置页的开关是 `role="switch"` 的按钮，空格和回车都切换，但焦点环只有 30% 透明度，几乎看不见。
- 模型菜单的 Thinking 是透明的复选框：键盘聚焦前后的截图逐字节相同，也就是完全看不到焦点；读屏软件读出来的是复选框；回车不切换。深色主题下关闭时的轨道用的是分隔线的颜色，和菜单底色几乎分不开。
- 两处原生复选框一个 16px、一个 13px；没加样式的那个在 Chrome 里是蓝色，和应用的中性色不一致。

开关做成按钮而不是藏起来的复选框：读屏软件读出来是「开关」，回车也能切换，和 WAI-ARIA APG 的 switch 模式一致。复选框保留原生 `<input>`：表单、`<label>` 关联、空格切换都是浏览器自带的，只需要把看得见的方块换成跟主题走的。两个都没有浮层和焦点管理，所以不引入 Radix。

分工写进了规范：一拨就生效的设置用 `Switch`；要点「提交」「保存」才生效的选项，或只影响当前这块界面的勾选，用 `Checkbox`。按这个分工，Thinking 是开关，「跟随最新」「包含未暂存的变更」是复选框。

`Switch` 不在 `SettingsPrimitives.tsx` 留 `Toggle` 别名：留了就还是两个名字，下次新代码不知道用哪个。

勾的大小是看了 1 倍屏的截图才改的：2 倍屏上 10px 的勾没有问题，1 倍屏上是一条灰色的虚线。shadcn/ui 的勾占方块的八成多（14px / 16px），12px / 14px 和它接近。

### 验证

- 改前、改后各拍 72 张截图（浅色、深色 1440×900，480×800 窄窗；2 倍像素比），逐像素比对：设置页四页、扩展页、Agent 服务器页共 18 张完全一致，说明 `Toggle` 换成 `Switch` 除了焦点没有别的变化；不同的 54 张都在预期之内（三处新外观、四处焦点、模型页两处的勾）。改前连拍两遍，除一张里随时间变的 mock 输出外完全一致。
- 键盘（三种视图一致）：四个控件都能用 Tab 到达并有看得见的焦点；两个开关空格和回车都切换；两个复选框空格切换、回车不切换；Thinking 和两个复选框点那一行的文字也切换（480px 下 Thinking 的文字在窗口外，点不到，见下面的遗留）；Thinking 切换后菜单不关。
- 另用 1 倍像素比拍了两处复选框、勾选 chip、拉取对话框，比较 10px 和 12px 的勾。
- 变异检查：把实现改坏 27 处（开关 9 处、复选框 10 处、Thinking 行 3 处、两处复选框的用法 5 处），每一处都有用例失败。第一遍「不跟随时也滚到底」没有用例失败，把那条用例改成先往上翻再取消勾选；提交弹层原来没有取消勾选的用例，补了一条。
- 全量 `pnpm test`：119 个单元通过（桌面端 359 个文件、4041 个用例通过，跳过的 7 个都是原有的）。三个浏览器回归脚本（`test:conversation-scroll`、`test:composer-palette-layout`、`test:file-grant-scope-layout`）通过。
- 全量测试第一遍有 2 个用例失败（`scripts/test/host-startup-scale.test.mjs`），和这次改动无关：这台机器上依赖包的 `dist` 是拉取 #223 之前构建的，脚本级测试测到的是旧的 Host。`pnpm test:changed` 只提醒「这次改动的包」的 `dist` 过期，全量 `pnpm test` 不检查，拉了别人的提交导致的过期两个都不会提醒；拉过新提交后先跑 `pnpm build:deps` 再跑测试。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 只在 Vite 开发服务器加 mock 数据上用 Chrome 157 看过，没有在 Electron 窗口、macOS 和 Windows 上看过。
  - 没有用真实读屏软件听过；角色和名称是从无障碍属性读出来的。
  - 提交弹层在浏览器 mock 里打不开（mock 没有 Git 仓库），截图时在页面里把环境快照换成了「有仓库」的结果，弹层本身是真实组件。
  - 选了强调色时开关的开启色和焦点框会跟着变，这次只看了默认的。
- **遗留**（已登记 `docs/exec-plans/tech-debt-tracker.md`）：
  - 模型能力的勾选 chip 和「获取可用模型」对话框的模型行是整块可点的 `role="checkbox"` 按钮，只共用了方块，没有并成一个组件。
  - 窗口宽度 480 时，模型菜单的选项面板有 158px 在窗口左边缘之外，「Thinking」「Effort」这些字看不到也点不到。改前就是这样，这次没有动。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/ui/Switch.tsx`（新增）
- `apps/desktop/src/renderer/components/ui/Checkbox.tsx`（新增）
- `apps/desktop/src/renderer/components/settings/SettingsPrimitives.tsx`
- `apps/desktop/src/renderer/components/composer/ModelPicker.tsx`
- `apps/desktop/src/renderer/components/right-panel/BackgroundTasksPanel.tsx`
- `apps/desktop/src/renderer/components/workspace/WorkspaceChromeControls.tsx`
- `apps/desktop/src/renderer/components/settings/models/model-fields.tsx`
- `apps/desktop/src/renderer/components/settings/models/FetchModelsDialog.tsx`
- `apps/desktop/src/renderer/components/settings/`、`extensions/`、`space/settings/` 下 19 个用开关的文件（只改导入和标签名）
- `apps/desktop/src/renderer/styles/tokens.css`（注释）
- `apps/desktop/src/renderer/test/ui-switch.test.tsx`、`ui-checkbox.test.tsx`（新增）
- `apps/desktop/src/renderer/test/composer.test.tsx`、`background-tasks-panel.test.tsx`、`workspace-chrome-controls.test.tsx`、`settings-primitives.test.tsx`、`settings-semantics.test.tsx`、`fixtures/accent-palette-preview.tsx`
- `scripts/check-frontend-design-tokens.mjs`、`scripts/check-frontend-theme-colors.mjs`、`scripts/test/frontend-design-tokens.test.mjs`
- `scripts/native-button-baseline.json`、`scripts/spacing-literal-baseline.json`
- `docs/design-docs/frontend/front-组件与交互模式规范.md`、`front-新功能开发清单.md`、`front-视觉token规范.md`、`front-设置页规范.md`、`front-聊天输入框规范.md`、`front-资源监控规范.md`、`front-工作台布局与面板交互规范.md`、`front-中间消息区规范.md`
- `docs/learnings/2026-09/settings-page-open-groups-and-semantic-color.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/releases/feature-release-notes.md`
