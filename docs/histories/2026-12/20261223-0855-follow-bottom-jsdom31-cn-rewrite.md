## [2026-12-23 08:55] | Task: 修贴底跟随偶尔停掉、jsdom 升到 31.3、className 上的模板字符串改写成 cn

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核、16 GB）`

### 📥 User Query

> User questions responses: Question next_items_7: Selected option(s) fix_main_red, follow_bottom, jsdom31_shim, cn_rewrite Question pr_split_7: Selected option(s) main_fix_alone_rest_one

这一份记后三项。提问里的原话：

- `follow_bottom`：「修掉流式输出时贴底跟随偶尔停掉（用户直接看得到的问题）」
- `jsdom31_shim`：「jsdom 31.3 加一个测试垫片先升（桌面端测试再快约 22%，这条路还没试过）」
- `cn_rewrite`：「模板字符串拼的 className 全部改写成 cn 并加检查（128 个文件，容易和别的前端 PR 冲突）」

分法是「修 main 的单独一个 PR，其余并成一个」。`fix_main_red` 在另一个 PR 里，记在 `20261223-0755-desktop-main-engine-driver-lazy.md`。

### 🛠 Changes Overview

**Scope:** `apps/desktop` 渲染端（会话滚动钩子、129 个组件文件的 `className`、测试 setup 和三个测试文件）、`apps/web` 一个页面、两个 `package.json` 和锁文件、`scripts/check-frontend-design-tokens.mjs`、前端规范和技术债表

#### 一、贴底跟随偶尔停掉

- 现象：回复输出到一半，视图停在原地，后面的内容都在屏幕下面，要点「滚动到底部」才看得到。
- 原因：回复里某一块渲染出来比原来矮（公式替换掉源码，矮 25px），滚动位置超过了新的上限，浏览器在布局时把它收回到新的底部，对应的 scroll 事件排到下一帧。事件处理之前内容又变高了（逐字显示往前放了一步，这种提交不改消息列表，会话视图的 layout effect 不跑）。处理函数拿收回后的位置和更早记下的位置比，得到「位置变小、不在底部」，当成用户往上滚，停掉了跟随。
- 改法：`use-conversation-scroll.ts` 的 `scrollToBottomIfStuck`（layout effect 和 ResizeObserver 都走它）确认在底部、或者把视图写到底部之后，把当时的 `scrollTop` 记进 `lastScrollTopRef`，scroll 事件拿它来比。多的只是一次对 `scrollTop` 的读取，前面刚读过同一组几何值，不会多触发布局。用户自己往上滚的判断没有变：位置比上一次知道的小，而且不在底部。
- 测试：
  - `use-conversation-scroll.test.ts` 加三条：scroll 事件晚到；只有 ResizeObserver 看到变矮；用户从跟随逻辑看到过的位置往上滚，仍然停。前两条在改之前失败。
  - `scripts/test-conversation-scroll.mjs` 末尾加一段真实 Chromium 里的回归：在帧回调里让最后一轮变矮 25px，在这一帧之后、下一帧的 scroll 事件之前让它变高，核对视图还在底部。改之前连跑 4 遍都失败（停在离底 274px）。

#### 二、jsdom 27.4 → 31.3

- 桌面端和 Web 端的 `jsdom` 从 `^27.4.0` 改成 `^31.3.0`。27.4 的 `getComputedStyle` 比 26.1 慢一倍，31.3 把这部分时间还回来了。
- 31.3 下原来过不了的三处：
  - Vitest 5.1 的 jsdom 环境给 `URL.createObjectURL` 垫了一层，要把 jsdom 的 `Blob` 转成 Node 的，读字节靠 jsdom 内部的一个文件。jsdom 31 把这个文件改了名，Vitest 找不到，遇到 jsdom 的 `Blob` 就抛「Vitest cannot read the bytes of a jsdom Blob」。`setup-dom.ts` 接住这一种错，发一个不重复的 `blob:` 地址，不读字节；别的错照旧抛。`setup-dom-environment.test.ts` 加两条用例，去掉垫片时第一条失败。
  - `minmax(0, 1fr)` 从 `style` 读回来是 `minmax(0px, 1fr)`，Chrome 157 也是这样。`split-view-expanded.test.tsx` 的两处期望值跟着改，仍是精确比较。
  - jsdom 31 自己有 `PointerEvent` 和指针捕获，不是活动指针时 `setPointerCapture` 抛 `NotFoundError`，和浏览器一致。`trajectory-relations.test.tsx` 原来用 `MouseEvent` 冒充指针事件（`pointerId` 是 0），换成带 `pointerId: 1` 的指针事件。`setup-dom.ts` 里给旧 jsdom 补的 `PointerEvent` 和三个空实现用不到了，删掉。
- 用时（同一棵代码、Vitest 5.1.2、vm 池、4 核，桌面端测试交替各跑两遍）：

  | jsdom | 第一遍 | 第二遍 |
  |---|---|---|
  | 27.4 | 129.2 秒 | 130.7 秒 |
  | 31.3 | 100.5 秒 | 101.2 秒 |

  快约 29 秒（22%）。两边都是 374 个文件通过，31.3 下没有未处理的错误。
- 锁文件里跟着变的：
  - jsdom 自己的依赖：删 21 个包，加 11 个。
  - `openai@7.19.0`（和带着它的 `@earendil-works/pi-ai@1.5.0`）的可选依赖 `undici` 从 8.12.4 变成 8.14.1。`openai` 把 `undici` 声明成可选的 peer（`>=5 <9`），pnpm 用锁文件里满足范围的最高版本来配；8.14.1 是 jsdom 31.3 带进来的，原来的 8.12.4 是 `unifont` 带进来的。仓库代码不加载这一份：只有 `openai/auth/x509-transport` 用它，仓库和 pi-ai 都没有用这个入口。Host 自己的代理走 `llm-service` 声明的 `undici ^7.30.1`（7.30.2），没有变。发布打包（`scripts/package-agent-cli.mjs`、`scripts/release-package.sh` 里的 `pnpm deploy --legacy --prod`）会把这一份装进发布包，所以包里那份文件的版本会变。
- jsdom 31.3 声明要 Node 22.22.2 以上（或 24.15 以上）。README 和 `docs/CICD.md` 里的 Node 版本说明跟着改。

#### 三、`className` 上的模板字符串改写成 `cn`

- 桌面端 128 个文件 314 处、Web 端 1 处：``className={`…${x}…`}`` 换成 `className={cn("…", x, cond && "…")}`。生效的类没有变，只是不再带多余的空格。
- 改写规则：固定的类名合成一个字符串参数；`cond ? "x" : ""` 写成 `cond && "x"`，`cond ? "" : "x"` 写成取反的条件；两边都有值的三元保留；`x ?? ""`、`x || ""` 直接写 `x`；把空格写在条件里面的（``${BASE}${open ? " rotate-90" : ""}``）按类名的边界拆开；由固定文字加一个值拼成的类名（`` `is-${kind}` ``）是一个类名，留成 `cn()` 里面的模板字符串（6 处）；原来折成几行的 6 处，改写后一个参数一行。
- 用一次性的语法树脚本改的，脚本没有进仓库。脚本对每一处做自检：把模板里它不展开的子表达式各取「一个类名」和「空字符串」两种值、比较取真假两种值，穷举所有组合，改写前后算出来的类名序列都要相同。315 处全部通过；故意把取反或加括号的规则改坏时，自检能报出来。
- 手工改的：
  - `SubagentsPanel.tsx` 的 `idleClass` 原来是开头带空格的字符串，改成假值或类名。
  - `MembersPanel.tsx` 一处分支里还有一层模板字符串，拆成两个参数。
  - 轨迹详情里的 `` `tj-promptDiffLine${line.kind}` `` 只有四种，改成查表（`PROMPT_DIFF_LINE_CLASS`），完整的类名在源码里搜得到。
  - 先赋给变量再传给 `className` 的 5 处模板字符串一起换成 `cn`（`CompactCommandBlock`、`ThinkingBlock`、`SplitView`、`SessionRow`、`ModelPicker`）。
- 检查：`check:frontend-tokens` 加一条 `classname-template-literal`，`className` 和传给子组件的 `xxxClassName` 上直接写模板字符串就报错，桌面端和 Web 端都查，没有例外表。改写之前它报 315 处。脚本测试加两条用例。
- 文档：token 规范 §11 和 §13、新功能开发清单、技术债表跟着改。

### 🧠 Design Intent (Why)

- **贴底跟随为什么记位置，不按输入事件判断**：技术债表原来写的修法是「改由输入来判断」（有滚轮、触摸、键盘、拖滚动条才算用户滚动）。读屏软件移动浏览位置、页内查找、焦点移到屏幕外的元素都会滚动，却没有这些输入事件，会被当成浏览器修正而拉回底部，正在读的位置会丢。记位置只改「拿什么来比」，用户往上滚的判断条件不变。
- **jsdom 的垫片为什么只接一种错、不读字节**：现有测试只拿 `blob:` 地址当预览图的 `src`，没有按地址取内容的。接住所有错会盖掉真的问题；自己实现读字节等于把 Vitest 那一层重写一遍。Vitest 认得 jsdom 31 之后这一段自然走不到。
- **`openai` 的可选依赖为什么不钉住**：它一直是随锁文件浮动的（上一次重新生成锁文件时从 7.30.2 变成 8.12.4），仓库代码不加载它。用 `pnpm.overrides` 钉在 8.12.4 会多一条要记得解除的配置。
- **`cn` 的检查为什么只看直接写在属性上的**：赋给变量再传进去的写法要靠变量名猜是不是类名，容易误报；现有的 5 处已经手工改掉，技术债表里记了以后多起来怎么办。

### 验证

- 贴底跟随：
  - 降速 4 倍、20 轮历史的 Markdown 流式回放（`?mock=markdown`，生产构建）。改之前：1440×900 下 12 遍里停 3 次（结束时离底 775px），480×800 下 8 遍里停 1 次（离底 803px）。改之后：24 遍和 8 遍里都没有停；其中 6 遍出现了同一个滚动事件（位置变小 25px、到达时离底 99px），都接着跟到了底。
  - 新加的单测和浏览器回归见上。
- jsdom：桌面端 374 个测试文件、Web 端测试全部通过；用时见上表。
- `cn` 改写：改写前后各构建一次，桌面端和 Web 端的 CSS 产物逐字节相同（桌面端 `index-hKhK8wC4.css` 254,993 字节、`katex-Bacb7gUM.css` 29,834 字节，Web 端 `main-CR2iFF5j.css` 51,911 字节，文件名里的内容哈希都没有变）；桌面端的 JS 产物少 579 字节。没有改任何用例。
- 三项都改完之后整套重跑：
  - `npm run ci`、`pnpm lint`、桌面端和 Web 端类型检查、`check:docs`、`check:current-docs`、`check:guard-data`（「守卫数据没有放宽」）、`check:perf-guards`、`check:hot-path-reads`、`check:scale-tests`、`check:frontend-tokens`、`check:frontend-theme`、`check:test-suite` 通过。
  - 桌面端测试 374 个文件 4256 条、Web 端 40 个文件 204 条通过。
  - 浏览器回归四个脚本（`test:conversation-scroll`、`test:control-bounds`、`test:composer-palette-layout`、`test:file-grant-scope-layout`）通过；截图比对 14 张都和基线一致；axe 没有比基线多的。
  - `pnpm test` 全量：123 个单元里 122 个通过。没过的是「脚本与进程级测试」，只失败桌面端装哪些包的名单那一条（576 条里 568 通过、1 失败、7 跳过），`main` 上就是红的，不是这次引起的，见 `20261223-0755-desktop-main-engine-driver-lazy.md`。

### 学习沉淀

- 扩写了 `docs/learnings/2026-07/scroll-navigation-needs-one-scroll-source-of-truth.md`，加一节「位置变小不等于用户上滚」：内容变矮时浏览器收回滚动位置、事件晚一帧到的时间线，为什么不按输入事件判断，以及怎么在单测和真实浏览器里卡住这个顺序。

### Unverified & Leftovers（未验证与遗留）

- 贴底跟随还覆盖不到一种顺序：变矮之后是别的代码强制了布局，同一帧里内容又在一次不经过跟随逻辑的提交里变高，然后 scroll 事件先于 ResizeObserver 到。没有复现过，记在技术债表里。
- 没有在真的 Electron 里、用真的模型输出验证贴底跟随；回放用的是浏览器里的 mock 数据。macOS 和 Windows 上没有跑。
- Vitest 的同一层垫片也管 `Request` 的 `Blob`、`FormData` 请求体，现在没有用例用到，用到时会抛同一个错。记在技术债表里。
- 没有构建发布包核对里面 `undici` 的版本，结论来自锁文件和 `pnpm deploy` 的行为。
- 用数组 `.filter(Boolean).join(" ")` 拼类名的 3 处没有动，记在技术债表里。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/conversation/use-conversation-scroll.ts`
- `apps/desktop/src/renderer/test/use-conversation-scroll.test.ts`
- `apps/desktop/scripts/test-conversation-scroll.mjs`
- `apps/desktop/package.json`、`apps/web/package.json`、`pnpm-lock.yaml`
- `apps/desktop/src/renderer/test/setup-dom.ts`
- `apps/desktop/src/renderer/test/setup-dom-environment.test.ts`
- `apps/desktop/src/renderer/test/split-view-expanded.test.tsx`
- `apps/desktop/src/renderer/test/trajectory-relations.test.tsx`
- `apps/desktop/src/renderer/` 下 130 个组件文件（`className` 改写，含 `components/trajectory/details/shared.tsx` 的查表）
- `apps/web/src/` 下 1 个页面文件
- `scripts/check-frontend-design-tokens.mjs`
- `scripts/test/frontend-design-tokens.test.mjs`
- `docs/design-docs/frontend/front-视觉token规范.md`
- `docs/design-docs/frontend/front-新功能开发清单.md`
- `docs/design-docs/frontend/front-轮尾与导航规范.md`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/CICD.md`、`README.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/learnings/2026-07/scroll-navigation-needs-one-scroll-source-of-truth.md`
- `docs/releases/feature-release-notes.md`
