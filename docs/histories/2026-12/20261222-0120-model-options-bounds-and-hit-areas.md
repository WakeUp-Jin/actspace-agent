## [2026-12-22 01:20] | Task: 模型选项面板留在窗口里，关闭的开关加描边，侧栏两处可点区域补齐

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 前端审计后续项：480px 窄窗下模型菜单的选项面板出界；开关关闭态看不清、折叠箭头点击区域小。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（renderer：模型菜单、`ui/Switch`、侧栏工作区行和会话行；浏览器回归脚本）、`.github/workflows/ci.yml`、`docs`

**Key Actions:**

- **模型选项面板的左右位置**：新增 `composer/model-options-placement.ts` 的 `placeModelOptions`。右边放得下（面板 210px 加两边各 8px）放右边，否则放左边；两边都放不下时选空得多的一边，往菜单上叠，叠到面板离窗口边缘 8px。`ModelPicker.tsx` 用负的外边距实现叠放。
- **模型选项面板的上下位置**：面板比菜单高、底边会伸出窗口时往上挪（`modelOptionsShiftUp`），挪到底边离窗口底 8px，最多挪到顶边离窗口顶 8px。面板渲染出来之后量一次，在浏览器绘制之前改位置。
- **窗口大小变化时收起面板**：位置是点「编辑」时算的，窗口变了就不对了。列表滚动、改搜索词原来就会收起。
- **`Switch` 关闭态加描边**：轨道外沿一圈 1px 的 `text-subtle` 内描边（`ring-1 ring-inset`），开启态的描边是透明的。尺寸和滑块不变。
- **工作区行的折叠按钮**：图标槽 16×16，用伪元素把可点区域向四周各扩 4px 到 24×24，外观不变。
- **会话行的标题按钮**：用伪元素把可点区域上下各扩 6px，撑满 30px 的行高。这一项不在最初的两个小项里，是量折叠按钮时发现的同类问题。
- **浏览器回归 `test:control-bounds`**：新增 `apps/desktop/scripts/test-control-bounds.mjs`，在真实 Chrome 里查上面四件事，进 CI 的「桌面端浏览器回归」，是第四步。
- **文档**：聊天输入框规范（选项面板的位置规则）、组件规范 §11（开关的描边和对标）、视觉 token 规范（`toggle-off`、`text-subtle` 的用途）、左侧会话栏规范（两处可点区域）、`FRONTEND_VERIFICATION.md`、`CICD.md`、发布记录、技术债。

### 🧠 Design Intent (Why)

**选项面板。** 面板原来只会放在菜单的左边或右边，哪边都放不下时照样放左边。在 Chrome 里量到的：跟进输入框在窗口 480、520px 宽时，面板有 158px 在窗口左边缘之外；新建页在 480、520、560px 宽时有 116px 在外面。「Thinking」「Effort」这些字看不到，也点不到。

两边都放不下时，能选的只有「叠在菜单上」和「在同一张卡片里换页」。这次做的是前一种：改动小，宽窗口下的样子一点不变。代价是叠着的时候面板盖住菜单右边一条（480px 下 42～84px），别的行的「编辑」和选中的勾被盖住，要换一个模型编辑得先收起面板。换页的做法登记在技术债里。

上下方向是量的时候发现的：菜单里只有一行（只配了一个模型，或者搜索到只剩一行）、这个模型的推理档位又多的时候，菜单只有 108px 高，面板有 329px 高，和菜单顶边对齐就有 117px 伸到窗口底部之外，最下面几档选不到。宽窗口下也一样，和窄窗无关。

窗口大小变化时选择收起，不重新算位置：菜单本身由 Radix 重新定位，是异步的，`resize` 事件里读到的菜单位置可能还是旧的。

**开关。** 关闭态的轨道色对白底只有 1.50:1（深色 1.74:1），浅色主题下一排关着的开关几乎看不出轮廓。没有把轨道加深：深灰的实心轨道排在一起会像「已开启」。保留浅轨道、加一圈描边，和未选的复选框「浅底加边」是同一个做法，Material 3 的开关关闭态也是这样。

描边用 `text-subtle` 而不是 `line-strong`：界面图形要对相邻颜色 3:1，`line-strong` 在浅色四种、深色两种底色上不到 3:1（最低 2.65:1），`text-subtle` 在八种底色上都够（最低 3.02:1），而且这个门槛已经由 `check:frontend-theme` 守着。描边用 `ring-inset` 画在轨道里面，控件的尺寸不变。

**可点区域。** 折叠按钮只有 16×16。会话行整行悬停变色，行上却没有点击处理，只有标题按钮能点，而按钮只有一行字高：30 行像素里只有中间 19 行点得中，上面 5 行、下面 6 行点了没有反应。两处都用伪元素扩可点区域，不改外观。

会话行的伪元素只加在按钮上：重命名时同一格里换成输入框，盖上去输入框就点不进去。扩 6px 是试出来的：5px 时最后一行像素点不到，8px 时伸进相邻的行。6px 比行高多出不到半个像素，所以行与行之间 1px 的间隔现在点了会打开下面一行，原来没有反应。

### 验证

- **选项面板，左右**（`?mock=long-session`、`?mock=empty`，480 到 1440px 八种宽度）：改后面板四边都在窗口里。480px 下面板在 x 261～471，盖住菜单 42px（跟进输入框）或 84px（新建页）。600px 及以上两个场景的位置和改前完全一样。
- **选项面板，上下**（跟进输入框，注入一个所有推理档位都能选的模型，搜索到只剩这一行，窗口高 760px）：480px 宽时改前面板 y 548～877，改后 423～752；900px 宽时改前 547～876，改后 423～752。菜单有四行时面板的底边本来就在窗口里，上下位置改前改后一样。
- **设置 › 模型的「用途」下拉**是同一个菜单：480、640、900、1440px 下改前改后都不出界。
- **开关**：浅色、深色各拍了设置 › 工具 页和放大的特写。描边对八种底色的对比度在真实浏览器里量，最低是浅色 `selected` 上 3.04:1、深色 `surface-raised` 上 3.03:1。
- **侧栏没有外观变化**：改前改后各拍 12 张（浅色、深色；静止、悬停会话行、键盘焦点、重命名、右键菜单、悬停工作区行），逐字节相同。
- **可点区域**：折叠按钮图标外 3px 点得到、5px 点不到。会话行 30 行像素每一行都点得到标题按钮，行外 2.5px 处点不到；点第一行和最后一行像素都能选中会话；在第一行像素上双击能进重命名，输入框没有被盖住。
- **会话行的拖拽排序**：在 Chrome 里从一行的第一行像素按下（改后这里是扩出来的可点区域），拖到下面第二行的下半部松开，改前改后排出来的顺序相同，插入线出现在同一行。
- **变异检查**：把实现改坏 42 处，41 处有用例或脚本失败。放置函数 10 处、`ModelPicker` 11 处、`Switch` 4 处、会话行 2 处由单测发现；另 15 处由 `test:control-bounds` 发现（不套用外边距、底边出界不往上挪、折叠按钮不扩或扩到 32×32、会话行扩 4px 或 8px、重命名的输入框被盖住、描边换成 `line-strong` 等）。没被发现的一处是等价变异：左边刚好放得下时，落到「两边都放不下」的分支算出来也是放左边、叠 0。
- **回归脚本在旧代码上失败**：四部分各自在对应的改动之前失败。会话行那部分的失败信息是 `000001111111111111111111000000`（1 是点得中的像素行）。
- 新增单测 19 条：`model-options-placement.test.ts` 9 条、`model-picker-options-placement.test.tsx` 8 条、`ui-switch.test.tsx` 1 条、`sidebar.test.tsx` 1 条。
- 全量 `pnpm test`：119 个单元通过（桌面端 364 个文件、4105 个用例通过，跳过的 7 个都是原有的）。四个浏览器回归脚本通过；Vite 的依赖缓存是冷的时四步合计约 48 秒。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 只在 Linux 的 Chrome 里看过（Vite 开发服务器加浏览器 mock，以及回归脚本里的独立页面），没有在 Electron 窗口、macOS 和 Windows 上看过。
  - 高面板的情况是用注入的模型和独立页面验证的，没有用真实的自定义模型配置。
  - 强调色只看了默认的。开关的描边不随强调色变。
- **遗留**（已登记 `docs/exec-plans/tech-debt-tracker.md`）：
  - 窄窗口下面板叠在菜单上时，别的行的「编辑」被盖住；按 Esc 关的是整个菜单；面板底色 96% 不透明，深色下被盖住的字会透出一点。
  - 点「编辑」时面板本来要贴着被编辑的那一行，实际上总是和菜单顶边对齐：代码里的上限恒为 0。改前就是这样，这次没有动。
  - 其它按盒子量不到 24px 的可点控件（轨迹页的请求分界圆点、「上下文用量」、使用统计表里的文字按钮等）没有动。
  - 会话行左右各 8px 的内边距、标题和行尾之间 6px 的缝仍然点不到。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/composer/model-options-placement.ts`（新增）
- `apps/desktop/src/renderer/components/composer/ModelPicker.tsx`
- `apps/desktop/src/renderer/components/ui/Switch.tsx`
- `apps/desktop/src/renderer/components/sidebar/WorkspaceSection.tsx`
- `apps/desktop/src/renderer/components/sidebar/SessionRow.tsx`
- `apps/desktop/src/renderer/test/model-options-placement.test.ts`、`model-picker-options-placement.test.tsx`（新增）
- `apps/desktop/src/renderer/test/ui-switch.test.tsx`、`sidebar.test.tsx`
- `apps/desktop/scripts/test-control-bounds.mjs`（新增）
- `apps/desktop/package.json`
- `.github/workflows/ci.yml`
- `docs/CICD.md`、`docs/FRONTEND_VERIFICATION.md`
- `docs/design-docs/frontend/front-聊天输入框规范.md`、`front-组件与交互模式规范.md`、`front-视觉token规范.md`、`front-左侧会话栏规范.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/releases/feature-release-notes.md`
