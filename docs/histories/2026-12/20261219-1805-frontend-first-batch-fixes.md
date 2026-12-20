## [2026-12-19 18:05] | Task: 前端审计后先修六项：包体积、深色主题、渲染出错的兜底、测试里的意外报错

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）。Electron 45 在 Xvfb 下启动，浏览器验证用 Chrome；没有 macOS、Windows 环境`

### 📥 User Query

> 看看现在的前端有什么值得优化的空间，主要包括：1. 渲染和资源占用 2. 样式规范与设计规范 3. 交互体验 4. 色彩颜色等。也就是看看在前端的最佳实践方面，有没有值得优化的地方……包括前端的测试套件之类的。

审计之后列了一张「建议先做」的表，用户选了「先修这 6 项并开 PR」。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（渲染端、主进程、renderer 测试）、`packages/util/shared`、`scripts/check-frontend-theme-colors.mjs`、前端规范。六项各一个提交；另有一个提交改了 `packages/core/runtime` 的一条测试用例，原因见「Design Intent」末尾。

**Key Actions:**

- **模型目录不再进前端包**：`@actspace/shared` 根入口的 `export * from "./custom-model-reasoning"` 把生成的模型目录带进了桌面渲染端和 Web 的首屏包。那个模块在顶层就用目录算一张表，打包时摇不掉；它的四个运行时导出在仓库里没有调用方。根入口改成只导出类型。新增 `model-catalog-entry-boundary.test.ts`：除 `./model-catalog-data` 外，`package.json` 里每个公开入口都不能加载生成的目录。
- **渲染端只打包一份 highlight.js**：`rehype-highlight` 经 `lowlight` 装进来的是 11.11.x，应用自己依赖 11.12.0，入口里有两份 core 和两套语法。`vite.config.mts` 加 `resolve.dedupe`。
- **深色主题下原生控件按深色绘制**：`base.css` 在浅色、深色、跟随系统的深色三个分支声明 `color-scheme`。`pnpm check:frontend-theme` 新增对这三个分支的核对。
- **深色主题启动时不再先闪一屏浅色**：`index.html` 默认 `data-theme="system"`。主进程在桌面端目录留一份主题副本 `startup-theme.json`，建窗口前恢复 `nativeTheme.themeSource`；窗口底色取和 `--act-color-bg` 相同的颜色，运行中换主题时跟着换。
- **渲染抛错时只换掉出错的那一块**：新增 `components/ui/ErrorBoundary.tsx`，包在四处：整窗（「界面出错了」和「重新加载」）、右侧面板的标签内容和设置页的内容区（主提示、「重试」、收起的详情）、聊天里单条回复的 Markdown（退回原文）。
- **测试里没预期到的 `console.error` 算失败**：新增 `test/helpers/console-error-guard.ts`，`test/setup.ts` 在每个用例前后接上。接上后第一次全量有 109 个用例失败，分布在 43 个文件：104 个是 React 的「not wrapped in act」，共 546 条；5 个是 `host-feedback` 里产品预期的错误日志。逐个按原因改了用例，写法对照表在 `front-preload-bridge与mock规范.md` §8。

| 未压缩 / gzip | 改前 | 去掉模型目录 | 再去掉第二份 highlight.js | 六项都做完 |
|---|---|---|---|---|
| 桌面入口 chunk | 2084.3 / 617.6 kB | 1876.4 / 600.9 kB | 1723.2 / 556.8 kB | 1725.9 / 557.8 kB |
| Web 主包 | 441.2 / 90.8 kB | 233.2 / 73.1 kB | 不涉及 | 233.2 / 73.1 kB |

表里是 `pnpm build` 时 Vite 报的数字（1 kB = 1000 字节）。模型目录在两边各占约 208 kB，第二份 highlight.js 约 153 kB；最后一列多出的约 2.8 kB 是后面几项新增的渲染端代码（错误边界、「界面出错了」那一页等）。

### 🧠 Design Intent (Why)

六项是审计里改动小、收益确定的那一批。几处取舍：

- **highlight.js 用 `resolve.dedupe`，不用 pnpm overrides**：lowlight 最新版要求的仍是 11.11.x，overrides 会改整个 workspace 的安装结果，这里只需要渲染端打包时统一到一份。应用本来就把自己的语法表传给 `rehype-highlight`，变的只是 lowlight 用哪一份 core。
- **启动主题在主进程留副本**：用户选的主题存在渲染端的 localStorage，主进程建窗口时读不到。副本只给启动用，偏好仍以渲染端为准；副本缺失或损坏时按跟随系统启动，渲染端起来后再同步。审计时设想的是「窗口先不显示，等页面画好再显示」，实测去不掉亮帧（见下），没有采用，换成了这份副本。
- **错误边界只包四处**：都是「这一块坏了，旁边还能用」最明确的位置。聊天里的 Markdown 在所在轮还在流式时不逐段重试，因为每次都要从头解析整条回复。
- **act 警告逐个用例修，不统一压掉**：在 setup 里卸载前统一等一拍，三行就能让 546 条警告消失，但用例照样在数据回来之前断言，以后新写的同类用例也会静默通过；全局关掉 act 检查则连真问题也看不到。所以守卫把 act 警告当失败，每个用例自己等它依赖的异步工作。
- **守卫只管 `console.error`**：`console.warn` 全套件只有 4 条，都是产品预期的提示。

修 act 警告时顺带发现四处测试自己的问题，一并修了：`code-render-view` 的 `scrollTo` 桩在 React 提交阶段再进一层 act，把外层的队列清掉；`remote-session-prefs` 清理时，记录被还挂着的 hook 写了回去；`space-entry` 在 `afterEach` 里复位时，外壳发现「没有在看的 Space」又进了一次并重读；`space-engine-agent` 清空 store 时选择器还挂着。

**CI 上 `@actspace/runtime` 的一条用例在这个分支每次都失败，改了用例**（2026-12-19 补）。`packages/core/runtime/src/test/shell-scratch.test.ts` 的「sweeps again while the Host is alive and stops on disposal」在这个分支的 CI 上跑了 4 次（本 PR 3 次，叠在上面的 PR 1 次），4 次都失败。

- 用例本身有竞态：`createShellScratch` 启动时的那次清扫做真实读盘，用例随后删掉会话目录、把假计时器推进一小时。启动那次清扫如果还没结束，整点那次就被跳过；而启动那次看到的会话目录还在，于是脚本目录留了下来。
- 同一天其他没有改这条用例的分支（含 main）在 CI 上跑了 14 次，这条失败 1 次。这一片测试（`packages/core/**`、`packages/context/**`、`apps/cli`、`apps/web`）里，本分支和 main 不同的输入只有构建出来的 `@actspace/shared`：根入口不再加载模型目录。所以是这次改动让它在 CI 上从偶尔失败变成每次失败。
- 为什么会这样没有查清。本机单独跑这个文件、机器同时有别的负载时，两种根入口下它都会偶尔失败（各 20 次：现在的根入口失败 5 次，换回 main 的根入口失败 2 次），差别不足以说明原因。
- 改法和 [#172](https://github.com/WakeUp-Jin/actspace-agent/pull/172) 里对同一处的修改逐字相同：反复推进一小时，直到一次在删除之后开始的清扫跑完。两个 PR 谁先合并都不冲突。

### 验证

- **体积**：改前、这两步之后、全部做完之后各跑一次 `pnpm build`，数字见上表。入口里的 highlight.js 模块从 82 个降到 49 个，只剩 11.12.0。用 41 种语言的 54 段样例比过 lowlight 在两份 core 下的输出，完全一致。
- **原生控件**：Chrome 打开 mock 页面，三种组合（应用深色、跟随系统且系统深色、应用浅色但系统深色）各走 38 个界面状态，逐元素比对计算样式（约 18,295 个元素）：除 `html` 的 `color-scheme` 外没有变化。复选框（勾选、未勾选）和数字输入框改前改后各截图对照：深色下原来是白底，改后是深色。Electron 里六种「系统 × 应用主题」组合下，`html` 的 `color-scheme` 都和实际显示的主题一致。
- **启动**：Electron 在 Xvfb 下启动，每秒 60 帧录屏逐帧看，六种组合各启动两到三次，系统深色用 `--force-dark-mode` 模拟。改前，最终显示深色的三种组合每次启动有 100–117 ms 的亮帧，能看到浅色的「正在启动」占位页。改后占位页不再以浅色出现，窗口刚出现时还剩 33–67 ms（2–4 帧）纯色浅灰 `rgb(245,245,245)`，上面没有页面内容。把窗口改成 `show: false`、等 `ready-to-show` 再显示试了三次，分别剩 3、1、0 帧，判断是窗口系统映射窗口时的底色，Electron 的选项管不到。升级后第一次启动没有副本：系统浅色、应用深色时仍有 117 ms 亮帧；系统深色、应用浅色时多出约 33 ms 暗帧。`scripts/test/platform.test.mjs` 里 `native:` 开头的 5 条启动回归通过。
- **错误边界**：`error-boundary.test.tsx` 11 条。四个变异各自被用例抓住：去掉「出错的那一次更新不算」的判断、不响应 `resetKey`、流式期间也按正文重试、Markdown 不包边界。另做了一份只用于验证的构建，在四处各加一个按开关抛错的钩子（不改仓库文件）：Chrome 里四处兜底 × 浅 / 深 × 1440 / 480 宽共 16 组截图；Electron 里整窗兜底出现，点「重新加载」后恢复，右侧面板的一个标签抛错时输入框照常可用。
- **守卫**：守卫自己 9 条用例；去掉 setup 里的接线、让卸载排到检查之后、不清上一个用例的记录、不换掉遗留的 spy、不再打印，五个变异各自被抓住。带守卫的全量 renderer 测试跑了 5 轮，常规 2 轮、两轮并发 2 轮、`--maxWorkers=2` 1 轮，都是全部通过、日志里没有 act 警告。
- **工程检查**：`pnpm lint`、`pnpm typecheck`、`pnpm build`、`npm run ci`、`pnpm test:scripts`，desktop、shared、web 三个包的测试，以及 `check:frontend-tokens`、`check:frontend-theme`、`check:desktop-build-graph`、`check:docs` 通过。官网的测试和构建也跑过，新的发布记录出现在构建出的更新页里。
- **`shell-scratch` 用例**：本机同时开 6 个空转进程抢 CPU、单独跑这个文件，改前 16 次失败 6 次，改后 36 次全部通过。再按 CI「包测试 (1/2)」的命令、每轮先清掉 Vitest 的结果缓存跑整片：改前有效的两轮一轮失败在这一条、一轮通过，改后两轮都通过（`@actspace/runtime` 65 个文件、353 条）。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - macOS、Windows 上的启动和原生控件；系统真的切成深色时的启动。只在 Linux 的 Xvfb 下验过。
  - macOS 上「界面出错了」那一页顶部的窗口拖动区。
  - Web / PWA 只跑了构建和单测，没有在浏览器里点过。
  - 「包测试」第 2 片（`packages/` 下除 core、context 以外的包）没有在本机跑，交给 CI。
  - `shell-scratch` 那条用例在这个分支的 CI 上为什么每次都失败，没有查清，见上。改后的用例在 CI 上的结果要看这次推送之后的运行。
- **遗留**（都登记在 `docs/exec-plans/tech-debt-tracker.md`）：
  - 升级后第一次启动，应用主题和系统不一样时还会闪一次；Linux 下窗口刚出现时的 2–4 帧浅灰。
  - 错误边界只包了四处，主对话区的其他部分、侧栏、Space 右栏、`apps/web` 没有；懒加载分块加载失败时局部「重试」没有用。
  - 渲染端的错误只在控制台里，不落盘。
  - 前端包体积没有自动检查。
  - `custom-model-reasoning.ts` 的运行时导出和 `ModelDefinition.reasoningConfig` 已经没有调用方，设计文档还按在用来写。只改了根入口，模块没动。
  - 守卫不管 `console.warn`。另有 19 个用例结束时还有更新在路上（18 个是 Radix 弹层的异步定位），现在不报是因为卸载先发生，React、Radix 或测试框架升级后可能翻红，清单和查法在技术债里。
  - 新写的同步用例渲染会读数据的组件时会失败，失败信息指向规范 §8 的对照表。
  - 守卫自己的测试每轮会在日志里留两行故意打的报错，带说明文字。

### 学习沉淀

扩写了 `docs/learnings/2026-10/20261006-dev-only-code-out-of-bundle.md`，新增第 4、5 节：包的根入口 `export *` 把生成的数据带进两个应用（带一个不用构建就能拦住的测试写法），以及同一个库装了两个版本时两份都进包（带查法，和用 `resolve.dedupe` 之前要确认的事）。act 警告的几类原因没有另写，已经在 `front-preload-bridge与mock规范.md` §8 的对照表里。

### 📁 Files Modified

- `packages/util/shared/src/index.ts`、`home-layout.ts`、`test/model-catalog-entry-boundary.test.ts`
- `apps/desktop/vite.config.mts`、`index.html`、`src/renderer/styles/base.css`
- `apps/desktop/src/main/startup-theme.ts`、`index.ts`、`ipc/native.ts`、`window-security.ts`
- `apps/desktop/src/renderer/components/ui/ErrorBoundary.tsx`、`AppCrashScreen.tsx`、`main.tsx`、`RightPanel.tsx`、`settings/SettingsPage.tsx`、`messages/MarkdownProse.tsx`
- `apps/desktop/src/renderer/test/setup.ts`、`helpers/console-error-guard.ts`、`console-error-guard.test.tsx`、`error-boundary.test.tsx`，以及 44 个改了写法的测试文件和 fixture
- `scripts/check-frontend-theme-colors.mjs`、`scripts/test/frontend-design-tokens.test.mjs`
- `packages/core/runtime/src/test/shell-scratch.test.ts`
- `docs/design-docs/frontend/` 下的 token、组件、右侧面板、设置页、Markdown、bridge 与 mock 规范和新功能清单；`docs/design-docs/core-directory-layout.md`；`docs/design-docs/model-context/agent-model-catalog-and-usage-cost.md`
- `docs/releases/feature-release-notes.md`、`docs/exec-plans/tech-debt-tracker.md`
