## [2026-12-19 22:42] | Task: 界面出错时把错误写进日志文件

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 界面出错时把错误写进日志文件，方便事后排查

前端第一批修复加错误边界时登记的技术债：边界接住的错误只打在渲染进程的控制台里，重新加载后就没了，安装版的用户不开开发者工具看不到；事件回调和异步代码里的错误不经过边界，哪里都没记。这是用户选中的后续之一。

### 🛠 Changes Overview

**Scope:** `apps/desktop/src/main`（新文件 `renderer-error-log.ts`、`index.ts`、`verify-desktop.ts`、测试）、`apps/desktop/src/renderer`（`components/ui/ErrorBoundary.tsx`、新文件 `uncaught-errors.ts`、`main.tsx`、测试）、文档。

**Key Actions:**

- **主进程记主窗口页面的报错**（`main/renderer-error-log.ts`，`index.ts` 在主窗口加载页面之前挂上）：听主窗口的 `console-message`，error 级的写进 `desktop-v2.log`，一行一条 `renderer console error`，带正文、打出它的脚本和行号。渲染出错、没接住的异常和 Promise 拒绝、浏览器自己报的加载失败都在这一级。渲染进程退出或崩溃另记一条 `renderer process gone`。页面里嵌的子页面的输出不记。
- **写之前脱敏、截断、限量**：
  - 去掉 `sk-` / `key-` / `token-` 开头的密钥、Bearer 令牌、网址里的用户名和密码，再截到 8000 个字符。
  - 同一分钟里相同的正文只写一次，不同的最多 20 条。超出时留一条 `renderer console errors over limit`；下一分钟第一条输出到来时补一条 `renderer console errors skipped`，写上一分钟有多少条没写。
  - 应用一次运行最多 500 条，写满时留一条 `renderer console errors stopped`，重启后恢复。
- **渲染端把堆栈打成文本**：主进程拿到的只有控制台的文本，错误对象在里面只剩一行 `Name: message`。
  - 错误边界（`ErrorBoundary.componentDidCatch`）改成打 `error.stack`，组件栈前面加 `Component stack:`。
  - 新模块 `uncaught-errors.ts` 听 `window` 的 `error`、`unhandledrejection`，把堆栈再打一条，开头是 `[uncaught]`、`[unhandled rejection]`。`main.tsx` 在渲染之前调用它。
- **启动自检多一步**（`main/verify-desktop.ts`）：页面就绪后在页面里派发一个没接住的异常，日志里出现带堆栈的那一行才报就绪。三个平台的构建任务都跑这条用例（`scripts/test/platform.test.mjs` 的「renderer mounts with preload and a ready Host」）。
- **测试**：主进程新增 `main/test/renderer-error-log.test.ts` 8 条，渲染端新增 `test/uncaught-errors.test.ts` 4 条，`test/error-boundary.test.tsx` 的两条断言跟着输出格式改。
- **文档**：`RELIABILITY.md`「本地排障入口」写了日志里有哪些条目、怎么读；`SECURITY.md` 加「页面报错进日志」；存储与观测设计文档、`CICD.md`、组件规范 §1、新功能开发清单 §7、发布记录、技术债跟着改。

### 🧠 Design Intent (Why)

- **在主进程听控制台，不让页面经 IPC 上报**：页面不用配合，preload bridge 没起来、页面已经白屏时照样能记；浏览器自己报的错（CSP 拦截、资源加载失败）页面里的代码拿不到；也不用给 renderer 多开一个能往磁盘写东西的通道。
- **代价是只拿得到文本**：所以渲染端要改两处，把堆栈打成文本。其余 68 处 `console.error` 没动，其中把错误对象直接当参数传的，在日志里只有一行消息。
- **没接住的错误在日志里是两条**：浏览器自己报的 `Uncaught …`（只有消息）和补打的带堆栈的一条。`uncaught-errors.ts` 不调用 `preventDefault`，否则开发者工具里原生的那一条就没了。
- **限量是因为日志文件只在启动时滚动**：运行中不滚动，而页面可能每帧报一次错。去重按「这一分钟里写过的正文」，时间用 `performance.now()` 比较，没有定时器，页面不报错时不做任何事。超出每分钟的额度之后不再处理正文，只计数。
- **上限按应用一次运行算，不按窗口**：macOS 上关掉主窗口再打开是新的窗口。按窗口算的话，反复开关窗口可以一直写下去。
- **先脱敏再截断**：反过来的话，正好卡在截断处的密钥只剩半截，认不出来，会留在日志里。
- **脱敏只做三类**：和模型服务处理上游错误文本时去掉的三类一样（`redactLlmText`）。网址的查询串不动，因为开发态堆栈里的 `?v=…:行:列` 会被一起吃掉；`Basic` 不动，因为它是普通英文单词，误伤多。
- **没有直接用 `redactLlmText`**：它去掉网址用户名密码的那个正则在长输入上耗时随长度的平方增长（见下面「顺带看到」）。这里是先脱敏再截断，正文多长由页面决定，所以密钥那一类用 `@actspace/shared` 的 `redactToolText`（同一个正则），另外两类重写成从固定字面量开始匹配的写法，耗时和长度成正比。
- **渲染进程退出那一条**：任务原话里没有这一项。渲染进程崩溃时界面整个没了，页面里的代码来不及报任何东西，只有主进程知道。
- **启动自检里加一步**：主进程和渲染端各有单测，但「主进程有没有挂上」「渲染端有没有调用」这两处接线单测测不到；macOS、Windows 上 `console-message` 的行为本机也验不了。去掉任何一头，这条用例都会失败（见下）。
- **没有加 sourcemap**：日志里的堆栈是打包后脚本的位置。发布构建要另存 sourcemap、再配一个查源码的脚本，范围超出这次，登记了技术债。

### 验证

- **单测**：桌面全量 351 个文件、3986 条通过（新增 12 条）。`pnpm typecheck`、`pnpm lint` 通过。
- **变异**（只在 vitest 转换源码时替换，仓库文件没动）：两个新模块和 `ErrorBoundary` 的改动上共 40 处，每处都有用例失败。覆盖：级别判断、子页面、读不到帧时不抛、三类脱敏、脚本地址的脱敏、截断的顺序和标记、去重、每分钟额度、两种标记、`skipped` 的计数和清零、时间窗边界、运行上限、进程退出、默认限额。
- **脱敏耗时**：11 种输入（10 种专门为难正则的，如一长串字母数字、`sk-` 后一长串 `-`、`Bearer` 后一长串空白、`://` 后一长串字符，加一段正常的堆栈），1 MB 都在 10 ms 以内，长度翻 4 倍耗时约翻 4 倍。
- **Electron（Linux，Xvfb，空的数据目录）**，读 `desktop-v2.log`：
  - 干净启动：0 条页面报错。
  - 主栏渲染出错（只用于验证的构建里塞了一个按开关抛错的钩子，不改仓库文件）：2 条。React 自己打的一条 `TypeError: Cannot read properties of undefined (reading 'map')`，带脚本地址和行号；边界的一条 `[main] render failed TypeError: …`，2821 个字符，JS 堆栈 10 帧，后面是 `Component stack:`。
  - 没接住的异常：`[uncaught] Error: probe-uncaught` 带堆栈的一条，和 `Uncaught Error: probe-uncaught` 一条。Promise 拒绝同理。
  - `console.warn`、`console.log`：不记。
  - 带密钥的输出：写进去的是 `key [REDACTED] header Authorization: Bearer [REDACTED] url https://[REDACTED]@example.com/v1`，日志全文里找不到原值。
  - 2 万个字符的一条：截到 8000，结尾是 `…[truncated]`。
  - `iframe` 里的输出：不记。
  - 每帧一条相同的 198 KB 内容（122 条）：只写 1 条。
  - 同一条 3000 次，加不同的 500 条：这一分钟一共 20 条，加一条 `over limit`，日志约 25 KB。62 秒后再有输出时先补 `skipped { repeated: 3121, dropped: 492 }`，然后恢复记录。
  - `forcefullyCrashRenderer()`：`renderer process gone { reason: "crashed", exitCode: 2 }`。
- **主进程的开销**（同一环境，3 秒里每帧一条 198 KB 的 `console.error`，约 182 帧，看主进程的 CPU 时间）：不挂监听 382 ms，挂监听且在额度内 517 ms，挂监听且已超限 482 ms，空转 5 ms。病态情况下多约 135 ms，其中脱敏约 35 ms。
- **启动自检**（本机 Linux，`pnpm build` 之后）：`ACTSPACE_TEST_DESKTOP=1 node --test --test-name-pattern "renderer mounts" scripts/test/platform.test.mjs` 通过，4.6 秒。反过来各验一次：构建产物里去掉主进程的 `attach`，失败；渲染端构建里去掉 `reportUncaughtErrors()`，失败。
- **体积**：`pnpm build` 后桌面首屏 JS 1727.94 kB（改之前 1727.51，上限 1780），`pnpm check:bundle-size` 通过。
- **工程检查**：`pnpm check:docs`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`npm run ci`。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - macOS、Windows 本机都没验，靠三个平台构建任务里的启动自检。
  - 会话里每一轮的错误边界出错时，日志条目没在真实 Electron 里看过（空的数据目录里没有会话）。它的组件栈比主栏的深，安装态的脚本路径也更长，单条可能接近 8000 个字符的上限，超出的部分会被截掉。
  - 启动自检失败时，CI 的输出里只有「Desktop exited before reporting a ready window」，具体原因（`Renderer error did not reach the desktop log`）在测试数据目录的日志里。这是这条用例原有的报错方式。
- **遗留**（登记在 `docs/exec-plans/tech-debt-tracker.md`「renderer / 错误日志」）：
  - 堆栈是打包后脚本的 `行:列` 和短函数名，生产构建不出 sourcemap，没有对回源码的办法。
  - 其余 68 处 `console.error` 里的错误对象只有一行消息，普通对象是 `[object Object]`。
  - 资源监控悬浮窗的页面没接；`apps/web` 的报错没有落盘。
  - 一次运行写满 500 条后，这次运行里新的报错不再记。
  - 脱敏只认三类，其他形式的密钥认不出来。
  - 同一个渲染错误点「重试」后会再写一条：重试时的调用链和第一次不同，堆栈文本不一样，不算重复。
- **顺带看到、没有动**：`packages/llm/llm-service/src/redaction.ts` 的 `redactLlmText` 里，去掉网址用户名密码的正则 `/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi` 在一长串没有空白的字母数字上耗时随长度的平方增长（实测 4 千字符约 12 ms，8 千约 50 ms，1.6 万约 200 ms，3.2 万约 800 ms；带空格的普通文本不受影响）。它用在模型调用出错时的错误文本上，调用处是先脱敏再截断。登记在技术债「llm / 错误文本脱敏的耗时」。

### 📁 Files Modified

- `apps/desktop/src/main/renderer-error-log.ts`（新）、`main/index.ts`、`main/verify-desktop.ts`、`main/test/renderer-error-log.test.ts`（新）
- `apps/desktop/src/renderer/uncaught-errors.ts`（新）、`renderer/main.tsx`、`renderer/components/ui/ErrorBoundary.tsx`
- `apps/desktop/src/renderer/test/uncaught-errors.test.ts`（新）、`renderer/test/error-boundary.test.tsx`
- `docs/RELIABILITY.md`、`docs/SECURITY.md`、`docs/CICD.md`、`docs/design-docs/core-storage-and-observability.md`
- `docs/design-docs/frontend/front-组件与交互模式规范.md`、`docs/design-docs/frontend/front-新功能开发清单.md`
- `docs/releases/feature-release-notes.md`、`docs/exec-plans/tech-debt-tracker.md`
