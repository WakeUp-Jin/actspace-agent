# 调试器一直连着的 Node 进程：退出时等你断开；要了退出通知，它收尾完还在执行你发的话

一个工具用调试端口连着 Node 进程不放（内存采样工具每 0.5 秒问一句），进程的退出过程就跟着变了。不处理，进程退不掉。处理了（让进程退出前通知一声，存下数据再断开），进程在自己收尾完之后仍然执行发过去的表达式，这时有的接口会让它崩溃。结论：留着连接的工具，发给进程的每一句都要当成「可能在进程收尾之后执行」来选接口，并且在真实的 app 上、在收尾之后问一遍来核对。

关联：`docs/histories/2026-12/20261223-0302-heap-monitor-service.md`。另一篇讲用调试器「问什么」的：[问一个进程加载过哪些模块](loaded-modules-debugger-not-require-cache.md)。

## 为什么会这样

Node 进程（普通的 Node、`ELECTRON_RUN_AS_NODE` 起的 Electron、Electron 主进程都一样）退出时，只要还有调试器连着，就打印 `Waiting for the debugger to disconnect...` 然后一直等。界面进程不等。

等在哪一步，取决于进程怎么退出的：

```text
事件循环排空自己退出（收到 SIGTERM 后自己收尾的也算）、Electron 主进程 app.quit()：
  1. 进程收尾：Node 给内置模块存的内部状态到这里清掉
  2. 还有调试器连着 → 等
  3. 调试器都断开 → 退出

process.exit()：
  1. 还有调试器连着 → 等
  2. 调试器都断开 → 收尾，退出
```

等的时候进程还听不听调试器的，取决于调试器之前有没有要通知：

| | 没要通知 | 发过 `NodeRuntime.notifyWhenWaitingForDisconnect { enabled: true }` |
|---|---|---|
| 进程开始等的时候 | 发 `Runtime.executionContextDestroyed` | 发 `NodeRuntime.waitingForDisconnect` |
| 之后的 `Runtime.evaluate` | 报错 `Cannot find context with specified id`，不执行 | **照常执行** |
| 之后的 `HeapProfiler.stopSampling` | 能用 | 能用 |

要通知是为了知道「该存数据、该断开了」。代价在右边加粗的那一格：第一种退出方式下，表达式是在进程收尾之后执行的。

内存采样工具原来问主进程的那一句里有 `v8.getHeapStatistics()`。它要去拿 Node 给 `v8` 模块存的那份内部状态，收尾之后拿到的是空指针：

- Electron 45.2.3（内置 Node 24.22）上，主进程和 `ELECTRON_RUN_AS_NODE` 的进程都直接 SIGSEGV；
- 本机的 Node 22.24 上这一句是抛错（`illegal access`），不崩溃。

`process.memoryUsage()`、`process.cpuUsage()`、Electron 的 `app.getAppMetrics()` 不读那份状态，收尾之后照常回答（在 Linux 上量的）。

**它是偶发的。** 只有「已经发出去、进程还没执行」的那一句会落到收尾之后。每 0.5 秒问一次，一次往返一两毫秒，要正好撞上进程在收尾的那几十毫秒。2026-12-23 量的：带着记录器退出 68 次，崩 1 次。

## 三个会骗人的验证

1. **新开一条连接，在收尾之后问，不崩溃。** 表达式里的 `require` 是 `includeCommandLineAPI: true` 给的，每条连接第一次用的时候才装上；收尾之后装不上，表达式在 `require` 那里就抛 `ReferenceError: require is not defined`，走不到后面的调用。工具自己的连接在进程正常跑的时候就问过，`require` 一直在。
2. **拿普通的 Node 进程当替身，不崩溃。** 上面说了，Node 22 上是抛错。
3. **退出十几次都没崩。** 几十次才有一次的事，跑十几次全过说明不了什么。

## 稳定的做法

- **留着连接的工具自己处理退出。** 连上之后要通知；收到 `NodeRuntime.waitingForDisconnect` 就存下要的数据，然后断开。不处理的后果在桌面端量过：连着主进程，主进程一直不退；连着本机服务进程，服务进程收尾完不退，主进程等 35 秒后以退出码 1 退出。
- **发给进程的表达式放在一处，只调收尾之后还安全的接口。** 内存采样工具的在 `scripts/diagnostics/heap-monitor/probes.mjs`。要加接口，先过下面那条测试。
- **不想担这个风险就不要通知。** 那样进程一开始等就不再执行表达式，工具靠 `Runtime.evaluate` 报 `Cannot find context` 知道它要退了，`HeapProfiler.stopSampling` 照样取得到数据。代价是要等到下一次问才发现（最多晚一个采样间隔），而且判断依赖那句报错的文字。

## 怎么验证

把时机钉死，不靠碰运气。`scripts/test/platform.test.mjs` 的「what the memory recorder asks a process is safe after the process has finished its cleanup」对真实的 app 这样做，主进程和服务进程各一遍：

```text
连上调试端口
Runtime.evaluate（带 includeCommandLineAPI）      ← 进程正常跑的时候先问一次，require 这时装上
NodeRuntime.notifyWhenWaitingForDisconnect
等 NodeRuntime.waitingForDisconnect               ← 进程已经收尾完
Runtime.evaluate（同一句）                        ← 要求有回答
断开，要求 app 以 0 退出
```

把 `v8.getHeapStatistics()` 放回那一句，这条用例跑 3 次失败 3 次（主进程 SIGSEGV）；去掉之后 3 次都过。少了第一次问，第二次问在 `require` 那里就抛错，走不到 `v8.getHeapStatistics()`，进程不会崩。

## 自检

1. 这个工具在进程退出的时候还连着吗？它怎么知道进程要退了，断开之前要拿到什么？
2. 它发给进程的每一句，放到进程收尾之后执行会怎样？有没有测试在真实的 app 上这样问过？
3. 那条测试是不是用同一条连接、先在进程正常跑的时候问过一次？
