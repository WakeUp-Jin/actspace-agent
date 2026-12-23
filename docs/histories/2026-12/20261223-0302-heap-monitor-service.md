## [2026-12-23 03:02] | Task: 内存采样工具连上本机服务进程

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核 Intel Xeon，15 GB，内核 6.12；Electron 45.2.3 内置 Node 24.22.2，跑测试的 Node 是 22.24.0）`

### 📥 User Query

> （在后续事项里选了）内存采样工具连上本机服务进程。

技术债表里这一项原来写的要求：给服务进程开 inspector（`apps/desktop/src/main/service.ts` 起子进程时传参数），`monitor.mjs` 多连一个端口，并把服务进程的 RSS 和 CPU 记进 `samples.jsonl`。做完再重跑性能待办里的对比。

### 🛠 Changes Overview

**Scope:** `@actspace/desktop`（主进程启动服务进程的地方）、`scripts/diagnostics/heap-monitor/`、`scripts/run-electron-dev.mjs`、`scripts/test/`，以及工具说明、CI 说明、性能待办、技术债表、两篇学习文档。

**Key Actions:**

- **开发版的服务进程多开一个调试端口。** `pnpm dev` 设了 `ACTSPACE_INSPECT_MAIN=9229` 时，`scripts/run-electron-dev.mjs` 把服务进程的端口（主进程的 +2，即 9231；也可以自己设 `ACTSPACE_INSPECT_SERVICE`）经环境变量交给主进程。主进程启动服务进程时加上 `--inspect=127.0.0.1:<端口>`（`apps/desktop/src/main/service.ts` 的 `serviceInspectPort`）。只绑本机；打包后的 app 不加；值不是 1–65535 的十进制数也不加。
- **记录器多连一个进程。** `monitor.mjs` 每 0.5 秒问服务进程一句，把它的 pid、堆、RSS、CPU 写进 `samples.jsonl` 的 `service`，线程延迟写进 `serviceLagMs`；分配采样存成 `service-NNN.heapprofile`。主进程和服务进程同时问，一边忙不拖慢另一边的读数。服务进程重启时存下它这一段，新的进程起来接着录。
- **记录器连着的时候 app 退得掉了。** 连着调试器的 Node 进程退出前等调试器断开。记录器现在让主进程和服务进程开始等的时候通知它，存下最后一段分配采样就断开。原来的记录器不处理这件事：带着它退出 app，主进程一直停在 `Waiting for the debugger to disconnect...`。
- **每次采样问的那一句挪到 `probes.mjs`：进程开始退出之后它不再调任何接口，并去掉了 `v8.getHeapStatistics()`。** Electron 的进程收尾之后仍然执行发过去的表达式，执行到 `v8.getHeapStatistics()` 进程直接崩溃（见下面「退出时偶发的崩溃」）。每一句开头先看进程是不是已经开始退出（第一次执行时在进程里挂一个 `'exit'` 监听），开始退出了就回 `null`；记录器收到 `null` 不再问这个进程，等它的退出通知。`samples.jsonl` 的 `main` 少了 `heapLimit` 和 `mallocedMemory` 两个字段，`analyze.mjs` 没有读过它们。
- **`analyze.mjs` 认 `service`。** `top`、`callers`、`compare` 的进程可以写 `service`；`summary` 每 30 秒一行里多出服务进程的堆、RSS、延迟、CPU，没录到它的时间段不显示。
- **用例。**
  - `apps/desktop/src/main/test/service-inspect.test.ts`（新，3 条）：开发版按给的端口开；打包后的 app 不开；值不是端口时不开。
  - `scripts/test/heap-monitor-analyze.test.mjs`（新，4 条）：包含分配不重复算递归、`callers` 按调用链分组、`summary` 里服务进程的四个数、只在录到它的时间段显示。这个工具之前没有测试。
  - `scripts/test/heap-monitor-recorder.test.mjs`（新，3 条）：用带调试端口的普通 Node 进程当替身（`scripts/test/fixtures/recorded-process.cjs`）。
    - 记录器连着时进程照常退出、最后一段采样存下；
    - 服务进程退出后存下它那一段，换了一个进程接着录；
    - 进程开始退出之后（替身像 Electron 主进程那样先发 `'exit'` 事件、接着跑），记录器不再记它，不写没有读数的行，最后一段采样照样存下。
  - `scripts/test/platform.test.mjs` 加 2 条原生用例，启动真实的 app，三个平台的 CI 从源码跑时都跑：
    - 记录器连着主进程和服务进程时 app 以 0 退出（最多等 30 秒）、两个进程的采样都存下；
    - 记录器问的那一句，先在两个进程正常跑的时候问到有读数，等进程收尾完再问一遍，回答必须是 `null`，app 以 0 退出。
- **文档。** 工具说明重写（录哪三个进程、录不到什么、怎么录、CPU 的单位、连着调试器的进程退不掉）。CI 说明和 `scripts/test-suite-manifest.json` 写上新加的两次启动。性能待办去掉「录不到服务进程」。技术债表删掉这一项，新登记一条量的时候发现的问题（见「遗留」）。新建两篇学习文档。

### 📊 量法和数据

除了「macOS 上的失败和量测」一节，都在这台 Linux VM 上，从源码启动真实的 Electron（`xvfb-run`），每次用全新的数据目录，没有配置模型。临时脚本没有进仓库。

**连着调试器的进程怎么退出**（普通 Node 22.24、24.24 和 `ELECTRON_RUN_AS_NODE` 的 Electron 45.2.3 各试一遍）

| 退出方式 | 没有连接要过通知 | 有连接要过 `NodeRuntime.notifyWhenWaitingForDisconnect` |
|---|---|---|
| 事件循环排空、处理完 SIGTERM | 等调试器断开；收到 `Runtime.executionContextDestroyed`，之后 `Runtime.evaluate` 报 `Cannot find context with specified id`；`HeapProfiler.stopSampling` 能用 | 等调试器断开；要过通知的那条连接收到 `NodeRuntime.waitingForDisconnect`，这时进程已经收尾完。之后的 `Runtime.evaluate`：**Electron 照常执行**；普通 Node 不执行，回一个值是字符串 `illegal access` 的异常，`1+1` 也一样。`stopSampling` 都能用 |
| `process.exit()` | 同上 | 等调试器断开；这时进程还没有收尾，`Runtime.evaluate` 在普通 Node 和 Electron 上都照常执行 |

两种情况下，调试器不断开进程都不退出（3 秒后仍在）。

同一个进程上连两个调试器（Electron，Linux）：只要其中一个要过通知，进程收尾之后两个发的表达式都执行；没要通知的那一个收不到任何事件。

**记录器连着时退出 app**

- 原来的记录器：app 报就绪后退出，主进程停在 `Waiting for the debugger to disconnect...`，170 秒后脚本到时限时仍在；记录器被结束后它才退出。
- 现在的：app 以 0 退出，记录器以 0 退出。一次典型的结果：5 行采样里 4 行有服务进程，`main-001.heapprofile` 61 个采样，`service-001.heapprofile` 3,239 个。
- 从请求退出到进程退出（各 3 次）：不带调试端口 111–168 毫秒，带调试端口不连记录器 111–115 毫秒，连着记录器 168–218 毫秒。
- 较长的一轮（跑 4 次）：8 秒时结束服务进程 → 记录器存下第 1 段，0.9 秒后连上新的服务进程；16 秒时停记录器 → 三个进程的采样都存下，app 和服务进程照常跑；18 秒时再开一个记录器；26 秒时退出 app。`samples.jsonl` 里两个服务进程的 pid 都有，没有出错的行，两个写锁都放掉了。

**另一个调试器连着不断开时退出 app**（不是记录器，各量了一遍，连着服务进程的量了两遍）

| 连着哪个 | 结果 |
|---|---|
| 服务进程 | 主进程 35.0 秒后以退出码 1 退出。服务进程留到调试器断开，`host-launcher/.writer-lock` 留下。这期间再启动 app，2.3 秒后就绪，退出正常 |
| 主进程 | 50 秒后主进程仍在；调试器断开后以 0 退出 |

工具说明里原来想写「服务进程 15 秒后被主进程杀掉」，量出来不是：`DesktopService.stop()` 的 15 秒只在服务进程还持有写锁时才结束它，收尾完的服务进程已经放掉了锁。

**退出时偶发的崩溃**

较长的那一轮第 1 次，退出 app 时主进程 SIGSEGV。内核日志给的出错位置，反汇编后在 `node::v8_utils::UpdateHeapStatisticsBuffer`，读的是空指针。原因：

1. 记录器问主进程的那一句里有 `v8.getHeapStatistics()`；
2. 要了退出通知之后，进程收尾完仍然执行发过去的表达式；
3. 正好在退出那一刻发出去的那一句，是在 Node 清掉内部状态之后执行的。

在进程收尾之后各问一句（要了通知）：

| 进程 | 问的 | 结果 |
|---|---|---|
| 主进程 | `v8.getHeapStatistics()` | 主进程 SIGSEGV |
| 主进程 | `process.memoryUsage()`、`app.getAppMetrics()` | 有回答，app 以 0 退出 |
| 服务进程 | `v8.getHeapStatistics()` | 连接断开，服务进程没了；app 的退出码仍是 0 |
| 服务进程 | `process.memoryUsage()`、`process.cpuUsage()` | 有回答 |
| 普通 Node 22、24 | `v8.getHeapStatistics()`、`1+1` | 不执行，回 `illegal access`，进程以 0 退出 |
| `ELECTRON_RUN_AS_NODE` 的 Electron | `v8.getHeapStatistics()` | SIGSEGV；改成 `process.exit()` 退出时有回答（那时还没收尾） |

没要通知时，主进程和服务进程都报 `Cannot find context`，不执行，不崩溃。分配采样两种情况下都取得到（主进程，采样间隔 512 字节：没要通知 110 个采样，要了 114 个）。

出现的次数：

| 问的那一句 | 带着记录器退出 | 崩溃 |
|---|---|---|
| 有 `v8.getHeapStatistics()` | 68 次（较长的一轮 4 次；退出循环 12、16、20 次；短的 15 次；单次 1 次） | 1 次 |
| 去掉之后 | 20 次（两个记录器先后连、中途重启服务进程） | 0 次 |

去掉之后的那 20 次，内核日志里也没有新的致命信号（服务进程崩溃不影响 app 的退出码，所以另外看了内核日志）。

原生用例把时机钉死：等进程收尾完，把那一句再问一遍。

- 第一版（那一句只去掉了 `v8.getHeapStatistics()`；用例要求收尾之后有回答、app 以 0 退出）：放回 `v8.getHeapStatistics()`，跑 3 次失败 3 次（`[null, 'SIGSEGV']`）；去掉之后 3 次都过。
- 现在的（那一句开头先看进程是不是已经开始退出；用例要求收尾之后的回答是 `null`）：把开头的判断去掉，失败，报 `The main process was measured after it had begun to exit`，回答是一份读数；加上之后 Linux 上 3 次都过。macOS 上的结果见下面「macOS 上的失败和量测」。

记录器这一边由替身用例看住（第三条）：进程回 `null` 之后记录器不再记它。把 `monitor.mjs` 的循环换回第一版，这一条失败，报 `The recorder wrote a sample without a reading of the main process`；现在的 3 次都过。

**macOS 上的失败和量测**

PR 第一次推上去（`8acd03c95`）之后，CI 的 `构建与原生验证 (macos-latest)`（arm64）里新加的两条原生用例都失败（run 51146032821）。同一次里 Windows 和 Linux 上这两条都过。

- 第一条当时要求「窗口就绪后 10 秒内以 0 退出」。失败时的日志：记录器 19:19:33 存完两个进程的最后一段采样并断开；19:19:41 到时限，app 还在。也就是记录器放手 8 秒之后，主进程还没有退出。
- 第二条报 `The main process did not answer`：主进程的两次回答里有一次没有值。当时的报错不带原始回答，是哪一次、为什么，没有查明。最可能是第一次问得太早：调试端口比 app 自己的模块先就绪，刚连上就问，`require("electron")` 抛 `Cannot find module 'electron'`（Linux 上 8 次启动里 1 次，macOS x64 上 7 次里 1 次）。这条用例重写了：先问到有读数为止，失败时把原始回答带出来。

这台 VM 上没有 macOS。量法：开一条临时分支（`cursor/hm-mac-measure-4a5c`，没有开 PR，量完删掉），加一个只在这条分支上触发的 workflow，在 `macos-latest`（arm64）和 `macos-15-intel`（x64）上构建，然后跑量测脚本，输出和采样文件存成 artifact。一共 5 轮：run 51152119512、51157428043、51160300110、51164849782、51169586692。arm64 的任务经常排队约 20 分钟后因为没有 runner 被取消，所以 arm64 的数据比计划的少。

*进程收尾之后的行为和 Linux 一样。* arm64、x64 各量一遍（要了通知）：主进程收尾完 `1+1` 回 2；`process.memoryUsage()`、`process.cpuUsage()`、`app.getAppMetrics()` 有回答；第一版的那一句回读数，现在的那一句回 `null`；`HeapProfiler.stopSampling` 8–150 毫秒返回。Windows 上没有单独量，只有 CI 的结果：第一版的第二条用例要求收尾之后有回答，它在那里通过。

*慢的是 app 的退出本身。* 从窗口就绪（一就绪 app 就自己退出）到主进程退出。「第一版记录器」是 `8acd03c95` 的：要通知，问的那一句没有开头的判断。

| macOS arm64（5 个任务） | 不开调试端口 | 第一版记录器 | 现在的记录器 |
|---|---|---|---|
| 次数 | 24 | 26 | 36 |
| 范围（毫秒） | 467–5411 | 489–4086 | 441–12532 |
| 2 秒以上 | 4 次 | 4 次 | 7 次 |

macOS x64（3 个任务）三种情况都在 325–1461 毫秒，这台 Linux VM 上 107–349 毫秒。

三种情况 2 秒以上的比例差不多。最长的三次（9.1、12.1、12.5 秒）都是现在的记录器，也都出在同一个任务里；那个任务里不开调试端口的有一次 5.4 秒，第一版记录器有 3.5 和 4.1 秒，其余四个任务最长 4.9 秒。样本不够说明记录器对这段时间有没有影响。下面查到的等待发生在调试器断开之后，不开调试端口时也有。

*主进程在等什么。* 先排除了两种猜测：

- 「主进程已经退出，是子进程还拿着输出管道，`close` 才来得晚」：把主进程的 `exit` 和输出管道的 `close` 分开记，58 次 arm64 启动里两者相差不超过 9 毫秒。晚的是主进程自己。
- 「主进程在做同步的磁盘读写」：采样出来主线程在睡眠。

查法：主进程就绪 1.5 秒后还没退出时，用 `/usr/bin/sample` 对它采样 2 秒；报告里的地址用 Electron 发布的符号文件（`electron-v45.2.3-darwin-arm64-symbols.zip`）换成函数名。13 次采样里 6 次取到了调用栈；另外 7 次的报告里没有调用栈（`sample` 还没开始采，进程已经退出）。

| 哪一次 | 就绪到退出 | 主线程的采样落在哪 |
|---|---|---|
| 现在的记录器 | 12.5 秒 | 698 个全部在 ① |
| 现在的记录器 | 12.1 秒 | 700 个全部在 ① |
| 现在的记录器 | 9.1 秒 | 705 个全部在 ① |
| 不开调试端口 | 5.4 秒 | 684 个全部在 ① |
| 第一版记录器 | 4.1 秒 | 274 个在 ①，之后 388 个在 ② |
| 第一版记录器 | 2.1 秒 | 只采到最后 82 毫秒，79 个在 ② |

- ① `content::BrowserMainLoop::ShutdownThreadsAndCleanUp()` → `content::BrowserProcessIOThread::ProcessHostCleanUp()` → `base::Process::WaitForExitWithTimeout()` → `usleep`。Chromium 156.0.8078.80（Electron 45.2.3 用的版本）的 `content/browser/browser_process_io_thread.cc`：主进程断开和网络进程的连接之后，最多等 10 秒让网络进程自己退出（`kMaxSecondsToWaitForNetworkProcess = 10`，注释写的是为了让 cookie 和缓存写到磁盘上），到时间就把剩下的子进程都结束掉。
- ② `base::internal::TaskTracker::CompleteShutdown()`：等线程池里标了「退出前必须做完」的任务做完。在 ① 之后。

最慢的那个任务里，从记录器离开到主进程退出，15 次是 74–11623 毫秒，最长的两次是 11.2 和 11.6 秒，和「等满 10 秒，加上其余的步骤」对得上。

这段等待不是这次改动带来的：不开调试端口的那一次（5.4 秒）也整段停在 ①。main 上已有的那条原生用例（启动、就绪、退出，不连调试器）在 macOS 的 CI 上最近 17 次用了 6.5–13.9 秒（含启动）；Windows 上量到的一次是 4.2 秒。

网络进程那几秒在做什么，没有查明。第 5 轮让脚本在主进程晚退出时也对网络进程采样：跑完的那个任务 18 次退出里只有 1 次慢（2.1 秒），列进程时网络进程已经不在了；另一个任务没有排上 runner。

*改完之后在 macOS 上跑的结果。* 两条用例改成最多等 30 秒：桌面端自己等服务进程 35 秒后放弃并以退出码 1 退出，30 秒在它之内，「服务进程被拖住」仍然会让用例失败。在临时分支上连跑，arm64 16 次（3 个任务各 5 次，加整份文件 1 次）、x64 10 次（2 个任务各 5 次），两条都过；第一条 3.4–16.9 秒，第二条 3.3–8.5 秒。新的这两条在 Windows 上还没有跑过，看 PR 的 CI。

**服务进程启动一次分配多少**

空数据目录，单次启动，看 `service` 的合计分配：记录器赶在服务进程加载模块之前连上的 12 次是 173.7–181.5 MB，晚一步连上的 4 次是 117.8–121.8 MB（记录器每 0.5 秒看一次端口）。181.5 MB 的那一次，包含分配最多的几项：加载模块 45.1 MB；`validateCandidate` → `checkHarnessCompatibility` → `canonical`（`packages/composition/composition/src/harness-compatibility.ts`）32.2 MB；第一次下载模型目录（`catalog-sync.js` 的 `download`）12.9 MB，只在全新的数据目录上有。

**CPU 的单位**

Electron 的 `percentCPUUsage`：4 核的机器上让主进程一个线程跑满，读数是 25.0。所以是占整台机器的百分比。服务进程的 CPU 按同一个单位算（`process.cpuUsage()` 两次之差 ÷ 间隔 ÷ 核数）。

### 🧠 Design Intent (Why)

**为什么由主进程加参数，而不是服务进程自己开。** 分配采样要从进程启动录起，启动之后再用 `inspector.open()` 开就漏了加载模块那一段。主进程本来就负责组服务进程的命令行，加一个参数最直接。

**为什么打包后的 app 不加。** 连上调试端口的人可以在服务进程里执行任意代码，服务进程拿着会话、凭据和工具权限。判断用的是主进程里已有的 `packaged`（找服务入口、沙箱组件用的同一个），单独抽成 `serviceInspectPort` 是为了能测。

**退出时怎么知道进程要退了：要通知，还是不要。** 两种都试了。

- 要通知（采用）：进程一开始等就告诉记录器，退出只多几十毫秒。代价是 Electron 的进程收尾完仍然执行发过去的表达式。
- 不要通知：没有连接要过通知时，进程一开始等就不再执行表达式，记录器靠 `Runtime.evaluate` 报 `Cannot find context` 知道它要退了。代价是要等到下一次问才发现（退出和服务进程重启各多等最多 0.5 秒），判断依赖那句报错的文字。它也挡不住收尾之后的执行：通知是按进程算的，同一个进程上别的调试器要过通知（比如同时开着的 DevTools），记录器发的表达式照样在收尾之后执行。

两种都得让问的那一句自己在收尾之后不出事。要通知的那种更快、不靠报错文字。

**问的那一句怎么保证收尾之后不出事：自己看进程是不是已经开始退出，不靠「只调安全的接口」。** 第一版只去掉了 `v8.getHeapStatistics()`，留下的 `process.memoryUsage()`、`process.cpuUsage()`、`app.getAppMetrics()` 是量出来收尾之后还能回答的。这靠不住：哪个接口读 Node 的内部状态，从外面看不出来，升级 Electron 也可能变，而量错的后果是进程崩溃。现在每一句开头先看一个标记：`'exit'` 事件在进程清内部状态之前发出，那一句第一次执行时挂上监听；进程一开始退出，它就直接回 `null`，什么接口也不调。记录器收到 `null` 就不再问这个进程。

- 挡不住的一种：记录器第一次问的时候进程已经开始退出（刚连上，进程正好退出），监听挂晚了。
- 考虑过再拿 `process._exiting` 当第二个信号，没有加：Electron 主进程退出时不设它。
- 监听挂在 `process` 上。主进程和服务进程原来各有 0 个 `'exit'` 监听，不会引出「监听太多」的警告。

**`heapLimit` 和 `mallocedMemory` 没有加回来。** 它们来自 `v8.getHeapStatistics()`，就是会让进程崩溃的那个接口，而上面的判断有挡不住的一种情况。`analyze.mjs` 不读这两个字段；堆上限是启动时定的常数，不用每 0.5 秒记一次。有了开头的判断，按道理可以加回来（没有试），要不要由用户定。

**为什么两条原生用例三个平台都跑。** 连着调试器的进程怎么退出，是 Electron 自己的行为，普通 Node 不一样，只在一个平台上验过不够。CI 的三端构建任务本来就从源码启动真实的 app，多启动两次。量下来，收尾之后的行为 macOS 和 Windows 上和 Linux 一样，不一样的是退出要多久（见「macOS 上的失败和量测」）。

**为什么替身用例和原生用例都留。** 替身（普通 Node 进程）便宜、每个 PR 在必跑的脚本测试里跑，能看住记录器「跟着进程退出和重启」的流程。它看不住收尾之后的事：普通 Node 收尾之后什么都不执行。那一段只有真实的 app 上的原生用例看得住。

### 🔁 合入 main 和 #254 的分支（2026-12-23 16:40）

用户合并了一批别的 PR，问还开着的几个按什么顺序合并、有没有冲突。

- **和 `main` 没有冲突。** 合进来的是 `ad0b07d91`。「CI 里和 `main` 一样的两处失败」（桌面端依赖清单、启动预算）已经在 `main` 上修好，合进来之后这两条都通过。
- **和 #254 冲突一处，在这个分支里解决了。** 两个 PR 都往学习索引（`docs/learnings/README.md`）「Electron 打包、发布与工程」一组的末尾加条目，也都改这一组标题里的篇数（8 → 9、8 → 10）。先合并哪一个，另一个都在这两行冲突，换顺序躲不开。做法是把 #254 的分支合进这个分支：篇数 11，#254 的一条在前，这个 PR 的两条在后。没有 rebase，已有的提交没有动。
- **代价：要先合并 #254。** 这个分支里带着 #254 的提交。#254 合并之前，这个 PR 的改动列表里能看到 #254 的改动；先合并这个 PR，#254 的改动会跟着进 `main`。
- 两个 PR 都改、git 自动合并的三个文件逐个看过：`scripts/test/platform.test.mjs`（#254 在文件中间加一条用例和两个辅助函数，这个 PR 在文件头加导入、在末尾加两条用例）；`docs/exec-plans/perf-backlog.md` 和 `docs/exec-plans/tech-debt-tracker.md` 改的是不同的行。
- 合并之后在 Linux 上重跑（这个分支现在是 `main` 加 #254 加这个 PR）：`pnpm typecheck`、`pnpm check:guard-data`（没有放宽）、`pnpm test:changed --base origin/main`（26 个单元）通过；原生用例整份文件 9 条都过，里面有 #254 加的一条和这个 PR 加的两条；桌面主进程启动时加载的代码 1043 KB、205 个模块（预算 1068 KB、213 个）。
- 还开着的 6 个 PR 依次合到 `main` 上，每一步都没有冲突、必需检查都通过；6 个都合上之后全量测试（123 个单元）通过。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 两个 PR 合在一起之后，Windows 和 macOS 上没有在本地跑过，只有推送之后 CI 的结果。
  - 用的都是空数据目录，没有配置模型：没有带着真实的模型对话录过一轮。性能待办里 P10、P5、P6、P9 和「实机待重跑」的对比还没有重跑，要在真实使用的机器上录。
  - macOS 上的结果都来自 CI 的 runner，没有在真实的 Mac 上跑过。Windows 上只有 CI 里原生用例的结果，收尾之后的行为没有单独量；新的两条用例在 Windows 上的结果见 PR。
  - macOS 上退出时 Chromium 等网络进程的那几秒，网络进程在做什么没有查明；真实的 Mac 上这一段多长没有量。
  - Electron 的进程收尾完为什么还执行表达式（普通 Node 拒绝执行），没有查明。
  - 「同一个进程上只要有一个调试器要过通知，每个调试器发的表达式都在收尾之后执行」只在 Linux 上量过。
  - 记录器第一次问的时候进程已经开始退出，这种情况开头的判断挡不住；没有复现过，也没有用例。
  - 打包后的成品上没有用例核对「服务进程不开调试端口」，只有 `serviceInspectPort` 的单测。
  - 带着记录器长时间录（几十分钟、服务进程的采样很大）没有试过；服务进程的分配采样和主进程一样每 60 秒存一段。
- **遗留**：
  - 服务进程收尾完却不退出时，桌面端不会结束它（35 秒后以退出码 1 退出，服务进程留下）。已登记到 `docs/exec-plans/tech-debt-tracker.md`「服务边界 V1–V3 遗留」，要不要改由用户定。
  - 服务进程每次启动在核对插件候选时分配约 32 MB（`checkHarnessCompatibility` 里对每个插件的每个共享模块，把宿主的整张共享模块表各 `canonical` 一遍）。只看到分配量，没有量它占多少启动时间，没有登记成性能待办。

### 📚 学习沉淀

- 新建 `docs/learnings/2026-12/attached-debugger-runs-after-process-cleanup.md`：调试器一直连着的进程，退出时等你断开；Electron 的进程收尾完还执行你发的表达式，普通 Node 在同一步拒绝执行，所以发过去的每一句先看进程是不是已经开始退出，并在真实的 app 上核对。和已有的 `loaded-modules-debugger-not-require-cache.md`（用调试器问什么）不是同一个结论，互相链接。macOS 上的失败之后重写过一遍：第一版写的「Node 进程收尾完还在执行」是把 Electron 上量到的说成了所有 Node 进程的。
- 新建 `docs/learnings/2026-12/electron-quit-waits-for-network-process.md`：等 Electron app 退出的上限，要算上 Chromium 等网络进程的 10 秒；断言退出码，不断言退出有多快；退出慢先对主进程采样。里面记了 macOS runner 上采样、用 Electron 发布的符号文件把地址换成函数名的做法，和三个猜错的解释。和 `startup-limits-need-first-launch-numbers.md`（启动的时限按第一次启动定）是两个结论，所以单独一篇；那一篇正被 #254 改着，这次没有在它里面加反向链接。

### 📁 Files Modified

- `apps/desktop/src/main/service.ts`
- `apps/desktop/src/main/index.ts`
- `apps/desktop/src/main/test/service-inspect.test.ts`（新增）
- `scripts/run-electron-dev.mjs`
- `scripts/diagnostics/heap-monitor/monitor.mjs`
- `scripts/diagnostics/heap-monitor/probes.mjs`（新增）
- `scripts/diagnostics/heap-monitor/analyze.mjs`
- `scripts/test/heap-monitor-analyze.test.mjs`（新增）
- `scripts/test/heap-monitor-recorder.test.mjs`（新增）
- `scripts/test/fixtures/recorded-process.cjs`（新增）
- `scripts/test/platform.test.mjs`
- `scripts/test-suite-manifest.json`
- `docs/tools/heap-monitor/README.md`
- `docs/CICD.md`
- `docs/exec-plans/perf-backlog.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/learnings/2026-12/attached-debugger-runs-after-process-cleanup.md`（新增）
- `docs/learnings/2026-12/electron-quit-waits-for-network-process.md`（新增）
- `docs/learnings/README.md`
