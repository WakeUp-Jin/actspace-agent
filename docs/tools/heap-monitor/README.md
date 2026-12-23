# 内存采样工具

从 app 启动一直录到退出：
- 每 0.5 秒记一次各进程的内存、CPU 和线程延迟；
- 全程开着 V8 分配采样，包括已经被 GC 回收的对象。

录完之后，可以按函数统计「谁分配了多少 MB」、按调用链查来源，也能对比两轮的差异。

适用场景：
- 用户反馈卡顿、内存高；
- 改了高频路径（见 [性能与内存约定](../../coding-standards/perf-memory-conventions.md)）之后做实机对比。

要做的优化和每轮的结果记在 [性能待办](../../exec-plans/perf-backlog.md)。

## 录的是哪三个进程

| 名字 | 进程 | 里面跑的是什么 |
|---|---|---|
| `main` | Electron 主进程 | 窗口、桥、请求转发 |
| `renderer` | 界面进程 | React 界面 |
| `service` | 本机服务进程（主进程在 `apps/desktop/src/main/service.ts` 里用 `child_process.spawn` 起的 Node 进程） | Agent 循环、模型流式解析、会话读写、工具调用 |

2026-12-13（#153）之前 Agent 循环这些代码在主进程里，之后都在服务进程。查 `readEvents`、`parseStreamingJson` 这一类热点，看 `service`。

录不到的：

- **服务进程启动的子进程。** Shell 命令、沙箱、MCP 服务、外部引擎（Claude Code、Codex）都是另外的进程，分配采样和 `samples.jsonl` 里都没有。它们的内存和 CPU 用应用里的资源监控看（归在「Agent 子进程」，Windows 上不统计）。
- **打包后的 app。** 调试端口是开发版的启动脚本打开的。服务进程的端口由主进程在启动它时加上，只有开发版加；打包后的 app 设了 `ACTSPACE_INSPECT_SERVICE` 也不加：连上这个端口的人可以在服务进程里执行任意代码。

脚本在 `scripts/diagnostics/heap-monitor/`：
- `monitor.mjs`：录制；
- `probes.mjs`：录制时每 0.5 秒在主进程和服务进程里执行的那一句。进程退出的那一刻也可能执行到它，所以每一句开头先看进程是不是已经开始退出，开始退出了就什么接口也不调。文件开头写了原因和核对它的测试；
- `analyze.mjs`：分析。

录下的数据放在 `tmp/heap/<runN>/`，不进仓库。

## 录一轮

1. 用调试端口启动 app。主进程 inspector 用 9229，界面进程用 9230，服务进程用 9231，都只绑本机：

   ```bash
   ACTSPACE_INSPECT_MAIN=9229 pnpm dev
   ```

2. 另开一个终端开始录：

   ```bash
   node scripts/diagnostics/heap-monitor/monitor.mjs tmp/heap/run9
   ```

   - 加 `--wait-new`：已经在跑的 app 不录，等你重启后从启动那一刻开始录。
   - 端口不是 9229 时，录制这边也设同样的 `ACTSPACE_INSPECT_MAIN`。
   - 服务进程的端口默认是主进程的 +2。要单独指定就设 `ACTSPACE_INSPECT_SERVICE`，启动 app 和录制两边都要设。

3. 在 app 里做要测的操作。尽量和上一轮做同样的事：同样的会话数、同样的提问，自动审查和子 Agent 开关也和上一轮一致。这样两轮的数字才能比。

4. 保持应用运行，在录制终端按 Ctrl+C。核对 `main`、`renderer` 和 `service` 各自的「分配采样已保存」消息和输出目录。未连上的进程没有采样文件，已断开的连接可能缺最后一段。

   直接退出 app 也可以：主进程和服务进程的最后一段会存下，界面进程的最后一段拿不到（它退出时不等记录器）。要界面进程的完整数据，先按 Ctrl+C 再退出 app。

服务进程中途重启（更新插件、改设置之后）不用管：记录器存下它这一段，等新的进程起来接着录，段号接着往下排。

录下来的文件：

| 文件 | 内容 |
|---|---|
| `samples.jsonl` | 每 0.5 秒一行：主进程堆和 RSS、各 Electron 进程的工作集和 CPU、界面进程堆、主线程延迟（`mainLagMs`）；服务进程的 pid、堆、RSS、CPU（`service`）和它的线程延迟（`serviceLagMs`） |
| `main-NNN.heapprofile` | 主进程分配采样，每 60 秒一段 |
| `renderer-NNN.heapprofile` | 界面进程分配采样，每 60 秒一段 |
| `service-NNN.heapprofile` | 服务进程分配采样，每 60 秒一段 |

- **CPU 的单位：** 占整台机器的百分比，一个线程跑满是 100 ÷ 核数（4 核的机器上是 25%）。Electron 进程的数来自 `percentCPUUsage`，它就是这个单位；服务进程的按同一个单位算。
- **线程延迟：** 记录器问一句、进程答一句用了多久。线程被占住的时候答得慢，所以它近似「事件循环被占住多久」。
- **服务进程不在 `processes` 里：** 那一列来自 `app.getAppMetrics()`，只有 Electron 自己管理的进程。服务进程的内存是它自己报的。

`.heapprofile` 也可以拖进 Chrome DevTools 的 Memory 面板查看。

## 分析

```bash
A=scripts/diagnostics/heap-monitor/analyze.mjs

# 每 30 秒一行：主进程的堆、RSS、延迟、CPU，界面进程的 CPU 和内存，服务进程的堆、RSS、延迟、CPU
node $A summary tmp/heap/run9

# 分配最多的函数：自身分配，以及包含它调用的函数在内的分配
node $A top tmp/heap/run9 service --top=30
node $A top tmp/heap/run9 renderer --filter=components/messages

# 某个函数的分配是从哪些调用方来的（往上 5 层）
node $A callers tmp/heap/run9 service '^readEvents$' --depth=5

# 两轮都录到了服务进程时，按函数对比包含分配
node $A compare tmp/heap/run9 tmp/heap/run10 service --top=30
```

进程写 `main`、`renderer` 或 `service`。

### 怎么读

- **自身分配：** 内存就是在这个函数里申请的，例如 `JSON.parse`、字符串拼接、数组复制。
- **包含分配：** 这个函数加上它调用的所有函数一共分配了多少。看是哪段业务代码引发的，主要看这一项。
- **数字的含义：** 是采样期间**累计分配**了多少，不是常驻内存。分配多会让 GC 更频繁、CPU 更高、线程延迟更大。常驻内存看 `summary` 里的堆和 RSS。
- **对比两轮：** 两轮的工作量不同时（时长、请求数、自动审查次数），合计分配不能直接比，要按具体函数比，或者除以请求数。服务进程每启动一次就要分配一批，中途重启过的那一轮，这部分算了几遍：`samples.jsonl` 里 `service.pid` 变了几次，就是重启了几次。录到多少还看记录器连上得早晚：它每 0.5 秒看一次服务进程的端口，连上之前的分配录不到。2026-12-23 在 Linux 开发机上用空数据目录量，赶在服务进程加载模块之前连上时约 180 MB，晚一步连上时约 120 MB。
- **跨版本对比：** 函数名后面跟的是文件名，不带目录和行号，例如 `readEvents event-history.js`。不同包里同名的文件会合在一起，按函数名找。
- **2026-12-13 之前的轮次：** run1–run8 里 Agent 循环在主进程，和现在对比时，分别用 `top` 或 `callers` 看旧轮的 `main` 和新轮的 `service`。`compare` 只接受一个进程名，两轮都要有对应的采样文件。

## 连着调试器的进程退不掉

Node 进程连着调试器时，退出前会一直等调试器断开，终端里停在 `Waiting for the debugger to disconnect...`。主进程和服务进程都是这样。

- **记录器自己处理了。** 进程开始等的时候会通知它，它存下最后一段采样就断开，进程接着退出。
- **自己用 Chrome DevTools 连 9229 或 9231 时要手动断开。** 关掉 DevTools 的那个窗口就好。不断开就退出 app：
  - 连着 9229：主进程一直不退出，直到断开。
  - 连着 9231：服务进程收尾完之后不退出。主进程等它 35 秒，然后以退出码 1 退出；服务进程留到断开为止。这期间可以再启动 app。

## 常见热点的样子

| 现象 | 通常的原因 |
|---|---|
| 服务进程 `readEvents event-history.js`、`snapshotSessionJson` 很大 | 有代码在高频路径上整份读日志，内存窗口外的事件逐行从文件解析。用 `callers` 查是谁 |
| 服务进程 `parseStreamingJson`、`repairJson` 很大 | 模型流式返回工具参数时，每个片段都把已收到的全部参数重新解析一遍 |
| 界面进程 `renderRootSync`、`beginWork` 很大 | React 重新渲染太多，用 `--filter=` 限定到组件目录再看 |
| `summary` 里堆呈锯齿状大幅波动 | 短时间内大量分配又回收，按上面的方法找分配源 |
