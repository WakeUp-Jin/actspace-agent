## [2026-12-22 00:50] | Task: 官网首页：「Harness 自进化的流程」换成「一夜之间」，删掉其余三版原型

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> （四版原型里选定）D 一夜之间。

上一轮的背景见 [20261221-1620-site-home-titles-evolve-prototypes.md](20261221-1620-site-home-titles-evolve-prototypes.md)：用户觉得原来的四步页签太平，要更能让人看懂「Harness 在自己进化」，先出了四版原型。

### 🛠 Changes Overview

**Scope:** `apps/site`

**Key Actions:**

- **首页这一屏换成一块讲一夜的面板**：左上一只钟，下面是时间线，右边是当时的画面。03:00 Harness 工程师开始运行 → 03:06 发现 → 03:18 修改 → 03:40 评估 → 04:52 申请上线 → 09:12 你打开 ActSpace。夜里是深色，钟走到早上整块变成晨色，停在「批准」上等人点。
- **比原型多的**：时间线每条能点回去看；「批准」以后出现开着的插件「精简 bash 输出」和「撤销」，时间线多一条「你批准了」；面板下面有「重播」；多了 03:00 读会话的那张画面（原型里夜里只有三张）。
- **和原型不一样的**：
  - 不写版本号。原型里有「v12 → v13」，产品里 Harness 没有编号的版本，搬到首页时去掉了，批准以后改成显示这条修改对应的插件打开。
  - 条数对齐。原型写「6 条修改等你批准」，而「发现」那张画面列的是 4 条；首页上统一从 `evolveFindings.length` 取，批准以后是「还有 3 条」。
  - 窄屏上画面排在时间线上面，几张画面仍叠在同一格里（原型在窄屏上只占自己的高度，换画面时下面会跳）。
- **无脚本和「减少动态效果」**：页面输出时就是早上等批准的画面。没有脚本时时间线按钮停用、「批准」和「重播」不出现；开了「减少动态效果」不自己播，时间线照样能点。
- **删掉**：原来的四步页签（`EvolveDecision.astro`、`scripts/home-loop.ts`、`home.css` 里对应的样式、`home-features.ts` 的 `evolveSteps`）；四版原型（`pages/preview/evolve/`、`components/preview/evolve/`、`lib/evolve-lab.ts`、`scripts/evolve-lab.ts`、`styles/evolve-lab.css`）。`home-tabs.ts` 里只给竖排页签用的上下键分支一起删了。

### 🧠 Design Intent (Why)

- 选 D 的理由是它讲的是别的 Agent 没有的那件事：你不在的时候它自己把活做完，但生效要等你点头。所以整块的节奏是「夜里一路往前走 → 天亮 → 停住」，最后一步不自动播。
- 页面输出成最后一个阶段，而不是第一个：没有脚本、脚本出错、减少动态效果这三种情况下，看到的都是信息最全的一张（改了什么、为什么、评估结果），而不是一只停在 03:00 的钟。
- 进场动画只挂在 `data-playing` 上：自己播的时候东西一项项出现；人点时间线回看时内容直接是完整的，不用再等一遍。
- 样式单独放一个文件 `home-overnight.css`，`home.css` 里只留这一屏下面的四条事实。

### 📁 Files Modified

- `apps/site/src/components/home/EvolveLoop.astro`、`apps/site/src/scripts/home-overnight.ts`（新）、`apps/site/src/styles/home-overnight.css`（新）
- `apps/site/src/lib/home-features.ts`、`apps/site/src/lib/test/home-features.test.ts`、`apps/site/src/pages/index.astro`、`apps/site/src/scripts/home-tabs.ts`、`apps/site/src/styles/home.css`
- 删除：`apps/site/src/components/home/EvolveDecision.astro`、`apps/site/src/scripts/home-loop.ts`、`apps/site/src/pages/preview/evolve/`、`apps/site/src/components/preview/evolve/`、`apps/site/src/lib/evolve-lab.ts`、`apps/site/src/scripts/evolve-lab.ts`、`apps/site/src/styles/evolve-lab.css`
- 文档：`apps/site/DESIGN.md`、`apps/site/PRODUCT.md`、`apps/site/SCREENSHOTS.md`、`docs/releases/feature-release-notes.md`、`docs/exec-plans/tech-debt-tracker.md`

### ✅ Verification

- `apps/site`：`pnpm check`、`pnpm test`（59 项）、`pnpm build`（50 页）、`pnpm fonts:check`；根目录 `pnpm lint`、`pnpm check:docs`。
- 1440×900 下按时间点截图看六个阶段、批准、撤销、点时间线、重播；1280×720、820、390、320 宽度看版式，横向溢出和控制台报错都是 0。
- 键盘：Tab 能走到时间线每一条、「批准」「撤销」「重播」，深色底上焦点框是淡紫色；看不见的画面里的链接不进 Tab 顺序。鼠标点「批准」后焦点移到「撤销」但不显示焦点框。
- 「减少动态效果」：停在早上，时间线能点，能批准。关掉脚本：停在早上，没有「批准」和「重播」。
- 没验的：只在 Linux 的无头 Chrome 上看过，Safari、Firefox 和真实手机没看；`@property` 的颜色过渡在旧浏览器上会直接换色，没有实机确认。
