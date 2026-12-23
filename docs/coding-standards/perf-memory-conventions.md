# 性能与内存约定

这份约定来自 2026-11 的内存排查。运行一次 Agent，主进程短时间内分配了好几 GB，面板内存冲到 2～3 GB。逐处看，每段代码都是「功能正确」的；问题出在一类写法：**工作量跟着会话长度增长，又放在每次请求、每个流式片段、每帧这样的高频路径上反复执行**。会话短的时候测不出来，会话一长就成倍放大。

排查过程和数字见 [性能待办](../exec-plans/perf-backlog.md) 的「已完成」一节。工具见 [内存采样工具](../tools/heap-monitor/README.md)。

## 1. 先认出高频路径

写代码前先问：这段代码一次会话里跑多少次？下面这些路径按「会跑很多次」对待：

| 路径 | 频率 | 典型位置 |
|---|---|---|
| 每次模型请求 | 一轮几次到几十次 | agent-loop `contextInput` / `resolve`、context-engine、请求记录 |
| 每个流式片段 | 每秒几十次 | live 通道、`assistant` 增量、渲染进程 `applyLiveEvent` |
| 每帧渲染 | 每秒 60 次 | 聊天区 Markdown、平滑输出、轨迹投影 |
| IPC 轮询 | 每秒一次起 | 子 Agent 面板、后台任务、状态栏 |
| 每次审批 / 每次工具调用 | 一轮几次到几十次 | 自动审查、权限、工具结果投影 |
| 每次追加事件 | 每轮几十到几百次 | journal `append`、projection 注册表、校验器 |

在这些路径上新增或修改的函数，在注释或 PR 说明里写一句：**它的工作量和什么成正比**，例如「和本次新增事件数成正比」或「和整份会话长度成正比」。答案是后者时，按第 2 条改。

## 2. 高频路径的工作量不随会话长度增长

**禁止的写法**（高频路径上）：

- 整份读日志：`journal.iterateEvents()` 遍历全部事件、`journal.readEvents()` 不带范围或者范围很大、`registry.inspectSessionEvents(sessionId)`、`journal.events`。
- 为了找几条事件逐条读：`entries.flatMap(entry => journal.readEvents(seq, seq + 1))`。内存窗口（默认 512 条 / 4 MB）之外的事件每读一条都要从文件解析。
- 每次都从头重算整份投影，再从结果里取一小块。

**应该的写法：**

- **增量读：** 记住上次读到的 `seq`，下次只读之后的事件（`journal.eventsAfter(seq)`）。
- **追加时顺手维护：** 需要「某类事件的列表」时，在事件追加和加载的地方维护一份小索引。按类型取最新一条已经有 `latestSessionEvent`。
- **用已有的视图：** 对话内容用 `journal.surface`（内存里的、已信任的视图），不要回头读原始事件再推一遍。
- **有界扫描：** 必须往回找时，从末尾倒着按页读，找到就停，并写明上限。

只在低频路径上（打开会话、导出、恢复、用户点击一次的操作）允许整份读。写的时候在调用处注释说明为什么允许，静态检查（第 8 条）会要求这条注释。新写一处这样的注释（`perf-allow: 理由`）是给检查加了一个例外，先得到用户同意：PR 上的「守卫数据检查」会把它列出来。

允许整份读，不是允许读很多遍。同一次操作里有几处都要整份日志，就共用一次读出来的结果。打开一个会话读几遍由 `scripts/test/session-open-scale.test.mjs` 数着（先 `pnpm build:deps`，随 `pnpm test` 运行）：存过摘要、日志没再变的会话整份一遍，没存过摘要的两遍，事件超过 512 条时更早的那一段另外六遍，再多出一遍就失败。每一遍各是谁读的、为什么还没合并，见[性能待办](../exec-plans/perf-backlog.md)的 S11；往打开会话的路径上加一处要全部事件的代码之前先看那一条。打开之前只想知道会话归谁、归不归 Space、工作目录在哪这类摘要里有的事，问 `sessionSummary`（Runtime 里是 `summaryOf`），不要用 `inspectSession`：后者在会话没打开时把日志整份读一遍、折叠一遍。

允许整份读，也不是允许用时跟着日志长度的平方涨。把整份日志过一遍的代码（回放、折叠、导出），每条事件摊到的工作量不能跟着「前面已经有多少条」涨：不要每处理一条事件，就把累计的状态整份复制、整份排序或者整份校验一遍；整串处理完再做一次。逐条折叠的 reducer（投影定义的 `apply`）做不到这一点时，给它配一个一次处理整串事件的入口（`applyMany`），并用测试钉住两条路的结果一样。回放读模型由 `packages/core/runtime/src/projection/read-model-replay.scale.test.ts` 数着。

## 3. 只读数据不复制

- 已冻结的对象，或者刚 `JSON.parse` 出来、还没有别人引用的对象，不要再做 `snapshotSessionJson`、`structuredClone` 或 `JSON.parse(JSON.stringify(x))`。需要防改的，`Object.freeze` 就够了。
- 深拷贝只在**信任边界**做一次：IPC 入口、写盘前、插件交回的数据。之后在进程内传引用。
- 已信任的视图（日志交出的 surface 视图）直接引用，用版本号判断变没变，不要序列化后再比较。参考[上下文引擎规范](../design-docs/上下文管理引擎设计/agent-context-engine.md)「已信任的对话视图」。

## 4. 同一份内容只存一份

- 对话内容在日志里只存一次。其他结构存引用（`seq`、`messageId`），用的时候推出来，不存副本。参考 [对话内容只存一份](../design-docs/agent-plugin-runtime/agent-spec-surface-derived.md)。
- 高频、可丢的数据（流式增量）不写进持久日志，只走实时通道。
- 每次请求都差不多的大块内容（请求记录的上下文）只在变化时写完整内容，没变化就写引用。

## 5. 缓存要有键、有上限

- 缓存键用版本号（例如 `gen:count:lastSeq`、`throughJournalSeq`），不要用整份内容算哈希或 `JSON.stringify`。
- 每个缓存写明上限和淘汰方式；按会话存的缓存在会话关闭时释放。
- 已经结束、不会再变的结果（子 Agent 结束后的模型、用量）可以记住，不再重读。

## 6. 轮询有下限，没变化就不重算

- 能推送就不轮询。
- 必须轮询时：间隔不低于 1 秒；先比较版本号，没变化就直接返回上次的结果。
- 轮询处理函数也是高频路径，第 2 条同样适用。

## 7. 渲染进程

- 流式路径上，每帧的工作量和已经输出的长度无关：已经定稿的块 memo 住；只有最后一块重新解析，而且降频（参考 [流式 Markdown 解析降频](../design-docs/frontend/front-流式Markdown解析降频规范.md)）。
- 会话区的每一轮是 `content-visibility: auto`，视口外的轮不算样式、不排版。消息组件挂载时不读布局（`scrollHeight`、`offsetHeight`、`getBoundingClientRect()`、`getComputedStyle()` 等）：读一次，浏览器就把所在的那一轮整个排一遍，切换会话的耗时跟着轮数涨。要知道尺寸用 `ResizeObserver`，它等这一轮被渲染出来才通知；原因和验证方法见 [挂载时读布局](../learnings/2026-12/layout-reads-at-mount-defeat-content-visibility.md)。
- 主会话区只挂载已加载轮次的末尾一段：打开后是 20 轮（第一帧只挂视口里放得下的几轮，其余空闲时补齐），往上翻一次挂回 5 轮，点回到底部按钮、发送消息、跟着底部时来了新的一轮、自己滚回最底下并停下来就收回（[轮尾与导航规范](../design-docs/frontend/front-轮尾与导航规范.md)「只挂载末尾一段」）。按轮次找元素的代码不能假设每一轮都在 DOM 里，要用之前先经 `useConversationScroll` 把它挂上；算挂载范围的代码每次渲染的工作量和轮数无关，记着上次的位置，不扫描轮次列表。
- 渲染函数里不新建解析器、处理器、高亮器等重对象，统一做成模块级常驻。
- 实时事件到达时只更新受影响的那部分，不重算整份会话投影。
- 流式时消息列表每更新一次，消息数组和轮次数组都是新的。消息列表之外、按轮次画东西的组件（轮次导航、吸顶提问条）不能跟着整份重算：内容没变的项交回上一次的同一个对象，列表项的 memo 才成立；回调要读最新的列表时经 ref 读，不把列表放进依赖；effect 不因为列表换了引用就重挂监听、重读布局。
- 一个状态更新触发多次 `setState` 时，合并到同一帧。

## 8. 怎么验证

| 手段 | 什么时候用 | 命令 |
|---|---|---|
| 静态检查 | 每次提交。扫描整份读日志和深拷贝的写法；超出基线的文件报错，不在高频路径上的要写注释说明 | `pnpm check:hot-path-reads` |
| 规模测试 | 改了第 1 条里的任何路径。合成 1k 条和 10k 条事件的会话，断言读日志的条数、解析行数、拷贝次数不随规模增长。只计数，不计时 | 随 `pnpm test` 运行；写法见 [测试约定](#规模测试的写法) |
| 启动读取 | 每次提交。合成会话多、会话长的数据目录，各把 Host 真的启动一次，它到报告就绪为止读的文件数和字节数不随会话的个数和长度变；重启后第一次列会话，每个会话读的日志不随会话变长（第 11 条） | 随 `pnpm test` 运行；单独看用 `node --test scripts/test/host-startup-scale.test.mjs`、`node --test scripts/test/session-list-scale.test.mjs`（先 `pnpm build:deps`） |
| 覆盖检查 | 每次提交。核对 `scripts/scale-test-coverage.json`：高频入口都登记了对应的 `*.scale.test.ts`，每个规模测试都比较 1k 与 10k、用读取计数、不计时；静态检查基线里仍整份读日志的文件要么有规模测试，要么列在 `pending` 并写明原因 | `pnpm check:scale-tests` |
| 守卫清单 | 每次提交。核对 `scripts/perf-guards.json`：每项做完的优化登记的守卫测试都还在、没有被跳过（第 9 条） | `pnpm check:perf-guards` |
| 启动预算 | 每次提交。真的启动一次 Host，把渲染端和 Web 各构建一次，启动时加载的代码不超过 `scripts/startup-budget.json`（第 10 条）。桌面主进程要启动真实的 Electron，在 CI 里量 | 随 `pnpm test` 运行；单独看用 `pnpm check:startup-budget`。桌面主进程：CI 的「构建与原生验证」，本地用 `node scripts/check-startup-budget.mjs --desktop-main` |
| 守卫数据 | 每个 PR。上面几项的基线、清单和预算只能收紧：和目标分支比，被放宽就失败并列出放宽了什么，用户加标签后放行。新写一处 `perf-allow`、检查脚本的例外名单多一项、`test:scripts` 少跑一项检查也算放宽（[CI/CD 说明](../CICD.md#守卫数据检查)） | PR 上的「守卫数据检查」；本地先看用 `pnpm check:guard-data` |
| 实机采样 | 大改动之后，或者用户反馈卡顿、内存高的时候。按函数统计分配了多少 MB，和上一轮对比 | [内存采样工具](../tools/heap-monitor/README.md) |

### 规模测试的写法

- 用 `@actspace/session-journal/testing` 的 `syntheticSessionEvents(count)` 生成会话，用 `countingHistory(events)` 包住归档历史，统计读了多少行。
- 同一个操作在 1k 条和 10k 条事件上各跑一次，断言两次的读取行数相同（或者只差常数）。**不要断言毫秒数**：计时在不同机器上波动大，测试会偶尔失败。
- 有的操作本来就要把每条事件过一遍，比如把整份日志回放成读模型。这时比的是每条事件摊到的工作量：在 1k 和 10k 上各数一遍排序时的比较、整份复制、逐项检查的次数，除以事件数之后两边一样，或者不超过「只做一次」的上限。写法见 `packages/core/runtime/src/projection/read-model-replay.scale.test.ts`。
- 修 bug 时先写规模测试，确认它在旧代码上失败，再修。
- 文件名以 `.scale.test.ts` 结尾，并登记到 `scripts/scale-test-coverage.json` 的 `entries`（入口文件 → 测试）。`pnpm check:scale-tests` 会核对登记、写法，以及静态检查基线里仍整份读日志的文件是否都有规模测试或 `pending` 理由；`pending` 只能变短。

## 9. 做完的优化要有守卫

一项优化最常见的丢法，不是有人故意删掉它，而是后来加功能时顺手改回了慢的写法，而测试照样全部通过。所以每项优化做完，要留下一个**优化被改没了就会失败**的测试，并登记到 `scripts/perf-guards.json`：

```json
{
  "id": "client-store-append",
  "what": "客户端会话仓库追加事件时不回头扫描窗口里已有的事件",
  "tests": [{ "file": "packages/client/client/src/test/session-store-append-perf.test.ts", "name": "events already in the window when appending" }]
}
```

- `what` 用一句话写这项优化做了什么，带上提交号。`name` 是用例标题里的一段文字；整个文件都是守卫（比如规模测试）就不写 `name`。
- 守卫用例数的是次数：读了多少行、渲染了几次、调用了几次，不量毫秒，理由和规模测试一样。只有计时基准的优化，补一个计数的用例再登记。
- 写完守卫后把优化临时改回去，确认守卫会失败，再改回来。不会失败的守卫等于没有。
- `pnpm check:perf-guards` 核对登记的文件和用例都还在，并且没有 `skip`、`todo`、`skipIf`、`runIf`、`only`。守卫测试被删、改名、跳过都会报错。
- **守卫只能新增或加强。** 新功能和某条守卫冲突时，先想办法两样都保住。确实要放宽或删掉一条守卫，先问用户，并在 PR 说明里写明放弃了哪项优化、换来了什么。`pnpm test:changed` 发现改动碰到了守卫测试、基线或清单时会提醒这一条。清单里少了一条守卫或一个登记的用例，PR 上的「守卫数据检查」会失败，要用户加标签放行（[CI/CD 说明](../CICD.md#守卫数据检查)）；守卫测试里的断言有没有变松它看不出来，仍靠评审。

## 10. 启动时加载的代码有预算

启动变慢通常不是某一次改动造成的，而是一个个 `import` 加进启动路径累积出来的。`scripts/startup-budget.json` 记着四份上限。Host 和两个前端由 `scripts/test/startup-budget.test.mjs` 每次都真的量一遍；桌面主进程要启动真实的 Electron，由 `scripts/test/platform.test.mjs` 量，设了 `ACTSPACE_TEST_DESKTOP=1` 才跑：

| 量什么 | 怎么量 | 预算里的字段 |
|---|---|---|
| Host 启动 | 用全新的数据目录把 Host 启动一次，记下它报告就绪之前加载的每个模块文件 | `host.modules`（模块数）、`host.ownBytes`（自己代码的字节数）、`host.externalBytes`（第三方代码的字节数）、`host.externalPackages`（第三方包名单） |
| 桌面主进程启动 | 用全新的数据目录把桌面端启动一次。主进程报告输入框能用了的时候，带上它加载过的每个脚本文件（`apps/desktop/src/main/verify-desktop.ts`） | `desktopMain` 下同样的四个字段 |
| 渲染端首屏 | 把渲染端构建到临时目录，读 `index.html` 里的入口脚本和样式表，加上入口静态 import 的 chunk；再在全部 JS 里数只该有一份的库 | `renderer.initialJsBytes`、`renderer.initialCssBytes`、`renderer.lazyChunks`（必须留在首屏之外的 chunk）、`renderer.singleCopy`（只该有一份的库，和用来数它的一段文字） |
| Web 端首屏 | 同样的办法量 `apps/web` | `web.initialJsBytes`、`web.initialCssBytes` |

- 量的是个数和字节数，和机器无关。耗时和内存只打印出来参考，不比对。字节数是没压缩的大小，和 `pnpm build` 时 Vite 打印的是同一个数（Vite 按 1 kB = 1000 字节显示，这个脚本的提示按 1 KB = 1024 字节显示）。
- 启动路径上多了第三方包、任何一个数超过上限、只该有一份的库出现了两份，测试失败。前端的首屏变大，先查是什么变大了，常见的三种是同一个库装了两个版本、只该懒加载的代码被首屏静态 import、包的根入口把生成的数据带了进来，查法见[什么会让代码留在生产包](../learnings/2026-10/20261006-dev-only-code-out-of-bundle.md)第 4、5 节。然后把启动时用不到的代码改成用到时再 `await import()`，渲染端的整页组件放进 `lazy-pages.tsx`。确实必须在启动时加载的，手改预算，并在 PR 说明里写明多出来的是什么。放宽预算和放宽守卫一样，要用户同意：上限变大、`externalPackages` 变多、`lazyChunks` 变少、`singleCopy` 少了一个库或换了文字，同样由「守卫数据检查」拦住。
- 上限比写入时的数多留 5%；两个前端的首屏 JS 只留了 3%（渲染端 1,780,000 字节，Web 610,000 字节）。做完优化后跑 `node scripts/check-startup-budget.mjs --tighten`，把上限收紧到当前的数加 5%，已经比这更紧的不动。`--list` 列出 Host 各个包、前端首屏各个文件占多少，用来找是谁变大了。
- 预算只在 Linux 上比对（CI 跑的平台）；别的平台上换行符不同，字节数不一样。
- 桌面主进程那一份在两个地方量，用的是同一条用例、同一份上限：[工程 CI](../../.github/workflows/ci.yml) 的 `changes` 输出 `code=true` 时，在「构建与原生验证」中从源码启动 Linux 版本测量。只改普通文档的 PR 可能跳过这个任务。发布流程校验 Linux 安装包时，用解开的安装包再测一次（`scripts/desktop-release.mjs verify`）。本地的 `pnpm test` 不量它。要在本地看，先 `pnpm --filter @actspace/desktop build`，再跑 `node scripts/check-startup-budget.mjs --desktop-main`（可以加 `--list`、`--tighten`）；Linux 上没有显示环境时前面加 `xvfb-run -a`。

## 11. 启动到就绪读的数据不随数据量增长

数据目录只会越来越大：会话越来越多，每个会话越来越长。桌面端要等 Host 报告就绪才拿到它的端口、才连得上它，所以 Host 从启动到报告就绪读的东西不能跟着数据目录涨。

- 就绪之前不逐个打开会话，不读会话日志。启动时要核对每个会话的某件事，就挪到就绪之后在后台做；或者把要核对的东西另记成一个小文件，启动时只读它。
- `scripts/test/host-startup-scale.test.mjs` 每次都真的量：会话从 100 个加到 1,000 个，把 3 个会话各从 1,000 条事件加到 10,000 条，带附件的会话也从 100 个加到 1,000 个，前后各把 Host 启动一次，两次读的文件数和字节数要一模一样。不一样就失败，并按文件种类列出多读了什么。
- 数的是 Host 进程（连同它的工作线程和 fork 出来的 Node 子进程）经 `node:fs` 读了哪些文件、各多少字节，不量毫秒。数不到的有三样：原生代码自己读的文件（SQLite）、列目录、`stat`。往启动路径上加这三样里会跟着数据量涨的工作，测试发现不了，在 PR 说明里写清楚它和什么成正比。
- 就绪之后第一次列会话也一样，不能把每个会话的日志再整份读一遍。每次启动都要用、又只能从整份日志算出来的东西（会话列表的摘要），连同它是从日志的哪个版本算的一起存进 `cache/`；下次启动先问存储日志现在是哪个版本（`SessionStorage.fingerprint`，JSONL 读末尾 4 KiB），一样就直接用，不一样才重读。存的时候守两条：只在结果确实是从那个版本算出来时才配对；结果里不放依赖别的会话的字段（子会话显示的所有者来自父会话，用的时候再解析）。`scripts/test/session-list-scale.test.mjs` 每次都真的量：3 个会话各从 1,000 条事件加到 10,000 条，重启后第一次 `sessions.list` 每个会话只读日志末尾一块，第一次 `sessions.browse` 只读日志的头尾，前后读的字节一模一样。它管的是重启之后；没有存过摘要的第一次（新装、删了 `cache/`、升级后投影版本变了）仍然整份读，见[性能待办](../exec-plans/perf-backlog.md)「启动」S8。
- 计数本身有两条用例核对：每种读法都数到、而且只数一次；Host 打开一个会话时，读它的日志被数到了。这两条失败，先查 `scripts/test/fixtures/read-trace-hook.mjs` 是不是漏数或者数重了（Node 换了 `fs` 的内部实现就会这样），不是产品变慢了。
- 附件是「另记成一个小文件」的例子（[性能待办](../exec-plans/perf-backlog.md)已完成的「启动 S7」）。启动时要核对每个附件绑定的那次提交还在不在任务账本里，原来是把每个附件的会话都打开一遍。现在哪些附件还要核对记在 `host-uploads/unsettled.json`，提交被接纳后就从里面拿掉，启动时只读名单上的。这种名单只许多记、不许漏记：先把附件写进名单，再写让它变得需要核对的状态。升级前的数据没有名单，头一次启动全部核对一遍再写出名单，测试里另有一条守着「核对过一遍之后不再读」。

## 自检

提交前对自己改过的高频路径问五个问题：

1. 会话长 10 倍时，这段代码的工作量会变成 10 倍吗？
2. 这段代码有没有复制一份已经冻结或者刚解析出来的数据？
3. 一个流式片段、一次 IPC 轮询，会不会触发整份重算？
4. 有没有往启动路径或首屏上加新的 `import`？
5. 数据目录里的会话多 10 倍时，Host 启动到就绪要读的文件会变多吗？
