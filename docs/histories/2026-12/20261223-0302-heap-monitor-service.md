## [2026-12-23 03:02] | Task: 内存采样工具连上本机服务进程

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核 Intel Xeon，15 GB，内核 6.12；Electron 45.2.3 内置 Node 24.22.2，跑测试的 Node 是 22.24.0）`

### 📥 User Query

> （在后续事项里选了）内存采样工具连上本机服务进程。

技术债表里这一项原来写的要求：给服务进程开 inspector（`apps/desktop/src/main/service.ts` 起子进程时传参数），`monitor.mjs` 多连一个端口，并把服务进程的 RSS 和 CPU 记进 `samples.jsonl`。做完再重跑性能待办里的对比。

### 🛠 Changes Overview

**Scope:** `@actspace/desktop`（主进程启动服务进程的地方）、`scripts/diagnostics/heap-monitor/`、`scripts/run-electron-dev.mjs`、`scripts/test/`，以及工具说明、CI 说明、性能待办、技术债表、一篇学习文档。

**Key Actions:**

- **开发版的服务进程多开一个调试端口。** `pnpm dev` 设了 `ACTSPACE_INSPECT_MAIN=9229` 时，`scripts/run-electron-dev.mjs` 把服务进程的端口（主进程的 +2，即 9231；也可以自己设 `ACTSPACE_INSPECT_SERVICE`）经环境变量交给主进程。主进程启动服务进程时加上 `--inspect=127.0.0.1:<端口>`（`apps/desktop/src/main/service.ts` 的 `serviceInspectPort`）。只绑本机；打包后的 app 不加；值不是 1–65535 的十进制数也不加。
- **记录器多连一个进程。** `monitor.mjs` 每 0.5 秒问服务进程一句，把它的 pid、堆、RSS、CPU 写进 `samples.jsonl` 的 `service`，线程延迟写进 `serviceLagMs`；分配采样存成 `service-NNN.heapprofile`。主进程和服务进程同时问，一边忙不拖慢另一边的读数。服务进程重启时存下它这一段，新的进程起来接着录。
- **记录器连着的时候 app 退得掉了。** 连着调试器的 Node 进程退出前等调试器断开。记录器现在让主进程和服务进程开始等的时候通知它，存下最后一段分配采样就断开。原来的记录器不处理这件事：带着它退出 app，主进程一直停在 `Waiting for the debugger to disconnect...`。
- **每次采样问的那一句挪到 `probes.mjs`，去掉 `v8.getHeapStatistics()`。** 进程收尾之后执行到它会让进程崩溃（见下面「退出时偶发的崩溃」）。`samples.jsonl` 的 `main` 因此少了 `heapLimit` 和 `mallocedMemory` 两个字段，`analyze.mjs` 没有读过它们。
- **`analyze.mjs` 认 `service`。** `top`、`callers`、`compare` 的进程可以写 `service`；`summary` 每 30 秒一行里多出服务进程的堆、RSS、延迟、CPU，没录到它的时间段不显示。
- **用例。**
  - `apps/desktop/src/main/test/service-inspect.test.ts`（新，3 条）：开发版按给的端口开；打包后的 app 不开；值不是端口时不开。
  - `scripts/test/heap-monitor-analyze.test.mjs`（新，4 条）：包含分配不重复算递归、`callers` 按调用链分组、`summary` 里服务进程的四个数、只在录到它的时间段显示。这个工具之前没有测试。
  - `scripts/test/heap-monitor-recorder.test.mjs`（新，2 条）：用带调试端口的普通 Node 进程当替身（`scripts/test/fixtures/recorded-process.cjs`）。记录器连着时进程照常退出、最后一段采样存下；服务进程退出后存下它那一段，换了一个进程接着录。
  - `scripts/test/platform.test.mjs` 加 2 条原生用例，启动真实的 app，三个平台的 CI 从源码跑时都跑：记录器连着主进程和服务进程时 app 在 10 秒内以 0 退出、两个进程的采样都存下；记录器问的那一句，在两个进程收尾之后再问一遍，都有回答、app 以 0 退出。
- **文档。** 工具说明重写（录哪三个进程、录不到什么、怎么录、CPU 的单位、连着调试器的进程退不掉）。CI 说明和 `scripts/test-suite-manifest.json` 写上新加的两次启动。性能待办去掉「录不到服务进程」。技术债表删掉这一项，新登记一条量的时候发现的问题（见「遗留」）。新建一篇学习文档。

### 📊 量法和数据

都在这台 Linux VM 上，从源码启动真实的 Electron（`xvfb-run`），每次用全新的数据目录，没有配置模型。临时脚本没有进仓库。

**连着调试器的进程怎么退出**（普通 Node 22 和 `ELECTRON_RUN_AS_NODE` 的 Electron 各试一遍）

| 退出方式 | 没要通知 | 要了 `NodeRuntime.notifyWhenWaitingForDisconnect` |
|---|---|---|
| 事件循环排空、处理完 SIGTERM | 等调试器断开；收到 `Runtime.executionContextDestroyed`，之后 `Runtime.evaluate` 报 `Cannot find context with specified id`；`HeapProfiler.stopSampling` 能用 | 等调试器断开；收到 `NodeRuntime.waitingForDisconnect`，之后 `Runtime.evaluate` 照常执行，这时进程已经收尾完；`stopSampling` 能用 |
| `process.exit()` | 同上 | 同上，但这时进程还没有收尾 |

两种情况下，调试器不断开进程都不退出（3 秒后仍在）。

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
| 普通 Node 22 | `v8.getHeapStatistics()` | 抛 `illegal access`，进程以 0 退出 |
| `ELECTRON_RUN_AS_NODE` 的 Electron | `v8.getHeapStatistics()` | SIGSEGV；改成 `process.exit()` 退出时有回答（那时还没收尾） |

没要通知时，主进程和服务进程都报 `Cannot find context`，不执行，不崩溃。分配采样两种情况下都取得到（主进程，采样间隔 512 字节：没要通知 110 个采样，要了 114 个）。

出现的次数：

| 问的那一句 | 带着记录器退出 | 崩溃 |
|---|---|---|
| 有 `v8.getHeapStatistics()` | 68 次（较长的一轮 4 次；退出循环 12、16、20 次；短的 15 次；单次 1 次） | 1 次 |
| 去掉之后 | 20 次（两个记录器先后连、中途重启服务进程） | 0 次 |

去掉之后的那 20 次，内核日志里也没有新的致命信号（服务进程崩溃不影响 app 的退出码，所以另外看了内核日志）。

新加的原生用例把时机钉死：放回 `v8.getHeapStatistics()`，跑 3 次失败 3 次（`[null, 'SIGSEGV']`）；去掉之后 3 次都过。

**服务进程启动一次分配多少**

空数据目录，单次启动，看 `service` 的合计分配：记录器赶在服务进程加载模块之前连上的 12 次是 173.7–181.5 MB，晚一步连上的 4 次是 117.8–121.8 MB（记录器每 0.5 秒看一次端口）。181.5 MB 的那一次，包含分配最多的几项：加载模块 45.1 MB；`validateCandidate` → `checkHarnessCompatibility` → `canonical`（`packages/composition/composition/src/harness-compatibility.ts`）32.2 MB；第一次下载模型目录（`catalog-sync.js` 的 `download`）12.9 MB，只在全新的数据目录上有。

**CPU 的单位**

Electron 的 `percentCPUUsage`：4 核的机器上让主进程一个线程跑满，读数是 25.0。所以是占整台机器的百分比。服务进程的 CPU 按同一个单位算（`process.cpuUsage()` 两次之差 ÷ 间隔 ÷ 核数）。

### 🧠 Design Intent (Why)

**为什么由主进程加参数，而不是服务进程自己开。** 分配采样要从进程启动录起，启动之后再用 `inspector.open()` 开就漏了加载模块那一段。主进程本来就负责组服务进程的命令行，加一个参数最直接。

**为什么打包后的 app 不加。** 连上调试端口的人可以在服务进程里执行任意代码，服务进程拿着会话、凭据和工具权限。判断用的是主进程里已有的 `packaged`（找服务入口、沙箱组件用的同一个），单独抽成 `serviceInspectPort` 是为了能测。

**退出时怎么知道进程要退了：要通知，还是不要。** 两种都试了。

- 要通知（采用）：进程一开始等就告诉记录器，退出只多几十毫秒。代价是进程收尾完仍然执行发过去的表达式，所以问的那一句只能用收尾之后还安全的接口。
- 不要通知：进程一开始等就不再执行表达式，记录器靠 `Runtime.evaluate` 报 `Cannot find context` 知道它要退了。代价是要等到下一次问才发现（退出和服务进程重启各多等最多 0.5 秒），判断依赖那句报错的文字。而且读 Node 24 的源码，进程收尾那几毫秒里到的那一句仍然会在收尾之后执行（没有复现），问的那一句同样要安全。

两种都离不开「问的那一句要安全」和核对它的用例，要通知的那种更快、不靠报错文字，并且已经在这台机器上带着它退出过九十多次。

**为什么去掉 `heapLimit` 和 `mallocedMemory`，而不是想办法保住。** 它们来自 `v8.getHeapStatistics()`，没有别的安全接口能拿到。`analyze.mjs` 不读这两个字段；堆上限是启动时定的常数，不用每 0.5 秒记一次。

**为什么两条原生用例三个平台都跑。** 进程收尾之后哪些接口还安全，可能因平台而异（`app.getAppMetrics()` 各平台实现不同）。只在 Linux 上验过就说「安全」不够；CI 的三端构建任务本来就从源码启动真实的 app，多启动两次。

**为什么替身用例和原生用例都留。** 替身（普通 Node 进程）便宜、每个 PR 在必跑的脚本测试里跑，能看住记录器「跟着进程退出和重启」的流程。它看不住崩溃：普通 Node 上那一句是抛错，不崩。崩溃只有真实的 app 上的原生用例看得住。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 只在这台 Linux VM 上验过，用的是空数据目录，没有配置模型：没有带着真实的模型对话录过一轮。性能待办里 P10、P5、P6、P9 和「实机待重跑」的对比还没有重跑，要在真实使用的机器上录。
  - macOS、Windows 上没有在本机跑过。两条原生用例在 CI 的三端构建任务里跑，结果见 PR。
  - 打包后的成品上没有用例核对「服务进程不开调试端口」，只有 `serviceInspectPort` 的单测。
  - 带着记录器长时间录（几十分钟、服务进程的采样很大）没有试过；服务进程的分配采样和主进程一样每 60 秒存一段。
- **遗留**：
  - 服务进程收尾完却不退出时，桌面端不会结束它（35 秒后以退出码 1 退出，服务进程留下）。已登记到 `docs/exec-plans/tech-debt-tracker.md`「服务边界 V1–V3 遗留」，要不要改由用户定。
  - 服务进程每次启动在核对插件候选时分配约 32 MB（`checkHarnessCompatibility` 里对每个插件的每个共享模块，把宿主的整张共享模块表各 `canonical` 一遍）。只看到分配量，没有量它占多少启动时间，没有登记成性能待办。

### 📚 学习沉淀

- 新建 `docs/learnings/2026-12/attached-debugger-runs-after-process-cleanup.md`：调试器一直连着的 Node 进程，退出时等你断开；要了退出通知，它收尾完还在执行你发的话。和已有的 `loaded-modules-debugger-not-require-cache.md`（用调试器问什么）不是同一个结论，互相链接。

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
- `docs/learnings/README.md`
