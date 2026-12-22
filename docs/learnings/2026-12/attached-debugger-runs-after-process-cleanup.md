# 调试器一直连着的进程：退出时等你断开；Electron 的进程收尾完还执行你发的表达式

一个工具用调试端口连着 Node 进程不放（内存采样工具每 0.5 秒问一句），进程的退出过程就跟着变了。不处理，进程退不掉。处理了（让进程退出前通知一声，存下数据再断开），Electron 的进程在自己收尾完之后仍然执行发过去的表达式，这时有的接口让它直接崩溃；普通的 Node 在同一步拒绝执行。结论：留着连接的工具，发给进程的每一句都先看「进程是不是已经开始退出」，开始退出了就什么接口也不调；并且在真实的 app 上、在收尾之后问一遍来核对，普通的 Node 进程当不了替身。

关联：`docs/histories/2026-12/20261223-0302-heap-monitor-service.md`。另一篇讲用调试器「问什么」的：[问一个进程加载过哪些模块](loaded-modules-debugger-not-require-cache.md)。

## 为什么会这样

Node 进程（普通的 Node、`ELECTRON_RUN_AS_NODE` 起的 Electron、Electron 主进程都一样）退出时，只要还有调试器连着，就打印 `Waiting for the debugger to disconnect...` 然后一直等，等到每一条连接都断开。界面进程不等。

等在哪一步，取决于进程怎么退出的：

```text
事件循环排空自己退出（收到 SIGTERM 后自己收尾的也算）、Electron 主进程 app.quit() / app.exit()：
  1. 发 'exit' 事件
  2. 进程收尾：Node 给内置模块存的内部状态到这里清掉
  3. 还有调试器连着 → 等
  4. 调试器都断开 → 退出

process.exit()：
  1. 发 'exit' 事件
  2. 还有调试器连着 → 等
  3. 调试器都断开 → 收尾，退出
```

等的时候进程还执行不执行调试器发来的表达式，取决于两件事：有没有哪一条连接发过 `NodeRuntime.notifyWhenWaitingForDisconnect { enabled: true }`（下面叫「要过通知」），以及它是不是 Electron。第一种退出方式下量到的：

| 进程开始等之后 | 没有连接要过通知 | 有连接要过通知 |
|---|---|---|
| 收到的事件 | 开了 `Runtime.enable` 的连接收到 `Runtime.executionContextDestroyed` | 要过通知的那条连接收到 `NodeRuntime.waitingForDisconnect`，别的连接什么也收不到 |
| `Runtime.evaluate`，普通 Node 22.24、24.24 | 报错 `Cannot find context with specified id`，不执行 | 不执行：回一个异常，值是字符串 `illegal access`，`1+1` 也一样 |
| `Runtime.evaluate`，Electron 45.2.3 | 报错 `Cannot find context with specified id`，不执行 | **照常执行**，每一条连接发的都执行 |
| `HeapProfiler.stopSampling` | 能用 | 能用 |

要通知是为了知道「该存数据、该断开了」。代价在加粗的那一格：表达式是在进程收尾之后执行的。Electron 的「照常执行」在 Linux、macOS（arm64 和 x64）、Windows 上量出来一样，主进程和 `ELECTRON_RUN_AS_NODE` 的进程也一样；「每一条连接」是在 Linux 上量的。

收尾之后执行的表达式，调到要读 Node 内部状态的接口就出事。内存采样工具原来问主进程的那一句里有 `v8.getHeapStatistics()`：它去拿 Node 给 `v8` 模块存的那份状态，收尾之后拿到的是空指针，进程直接 SIGSEGV（Linux 上量的）。`process.memoryUsage()`、`process.cpuUsage()`、Electron 的 `app.getAppMetrics()` 那时照常回答。哪个接口读那份状态，从外面看不出来。

Electron 为什么和普通 Node 不一样，没有查明。Node 22 和 24 的源码里，收尾和等调试器的这一段都禁止执行 JS，普通 Node 的 `illegal access` 就是这道禁令；Electron 内置的是打过补丁的 Node 24.22，量出来是执行了。

**它是偶发的。** 只有「已经发出去、进程还没执行」的那一句会落到收尾之后。每 0.5 秒问一次，一次往返一两毫秒，要正好撞上进程在收尾的那几十毫秒。2026-12-23 量的：带着记录器退出 68 次，崩 1 次。

## 几个会骗人的验证

1. **拿普通的 Node 进程当替身，不崩溃。** 上面的表：普通 Node 收尾之后什么都不执行。替身只能测「工具放不放手」，测不了「工具问的那一句安不安全」。
2. **新开一条连接，在收尾之后问，不崩溃。** 表达式里的 `require` 是 `includeCommandLineAPI: true` 给的，每条连接第一次用的时候才装上；收尾之后装不上，表达式在 `require` 那里就抛 `ReferenceError: require is not defined`，走不到后面的调用。工具自己的连接在进程正常跑的时候就问过，`require` 一直在。
3. **连上就问一次，当作「进程正常跑的时候问过了」。** 调试端口比 app 自己的模块加载先就绪，刚连上就问，`require("electron")` 可能抛 `Cannot find module 'electron'`（Linux 和 macOS x64 上都量到过，大约 8 次启动里 1 次）。要问到有回答为止。
4. **退出十几次都没崩。** 几十次才有一次的事，跑十几次全过说明不了什么。
5. **自己不要通知，当作「我发的表达式收尾之后不会执行」。** 通知是按进程算的：同一个进程上别的调试器要过通知（比如同时开着的 DevTools），每一条连接发的表达式都照常执行，而没要通知的那条连接连事件都收不到。
6. **app 退得慢，就当成是连着的调试器拖住的。** 原生用例里写的「10 秒内退出」在 macOS 的 CI 上失败过：工具 8 秒前已经断开，app 还在。那一段是 Chromium 在等它的网络进程退出（最多 10 秒），在「等调试器断开」之后，不连调试器时也有。等退出的上限怎么定，见[等 Electron app 退出的上限，要算上 Chromium 等网络进程的 10 秒](electron-quit-waits-for-network-process.md)。

## 稳定的做法

- **留着连接的工具自己处理退出。** 连上之后要通知；收到 `NodeRuntime.waitingForDisconnect` 就存下要的数据，然后断开。不处理的后果在桌面端量过：连着主进程，主进程一直不退；连着本机服务进程，服务进程收尾完不退，主进程等 35 秒后以退出码 1 退出。
- **发给进程的表达式先看进程是不是已经开始退出。** `'exit'` 事件在收尾之前发出（Electron 主进程是在 app 的 `quit` 事件里发的）。表达式第一次执行时在进程里挂一个监听，记下「已经开始退出」；之后每次执行先看这个标记，开始退出了就直接回 `null`，工具收到 `null` 就不再问。内存采样工具的在 `scripts/diagnostics/heap-monitor/probes.mjs`：

  ```js
  const state = process[Symbol.for("actspace.heap-monitor")] ??= (() => {
    const state = { exiting: false };
    process.once("exit", () => { state.exiting = true; });
    return state;
  })();
  if (state.exiting) return null;
  ```

  这样不用去猜哪些接口收尾之后还安全。它挡不住的只有一种：工具第一次问的时候进程已经开始退出，监听挂晚了。
- **不要靠「只调安全的接口」。** 哪些接口安全是量出来的，换一个 Electron 版本要重量，而量错的后果是进程崩溃。

## 怎么验证

把时机钉死，不靠碰运气。`scripts/test/platform.test.mjs` 的「the memory recorder stops measuring a process once the process has begun to exit」对真实的 app 这样做，主进程和服务进程各一遍：

```text
连上调试端口
Runtime.evaluate（带 includeCommandLineAPI），问到有回答为止   ← 进程正常跑：要求回答是读数
NodeRuntime.notifyWhenWaitingForDisconnect
等 NodeRuntime.waitingForDisconnect                            ← 进程已经收尾完
Runtime.evaluate（同一句）                                     ← 要求回答是 null
断开，要求 app 以 0 退出
```

把表达式开头的那几行去掉，这条用例失败：收尾之后的回答是一份读数，不是 `null`。

## 自检

1. 这个工具在进程退出的时候还连着吗？它怎么知道进程要退了，断开之前要拿到什么？
2. 它发给进程的每一句，进程开始退出之后还会去调接口吗？有没有测试在真实的 app 上、在收尾之后问过？
3. 那条测试是不是先问到有回答、再等退出通知？
