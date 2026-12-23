# 等 Electron app 退出的上限，要算上 Chromium 等网络进程的 10 秒

一条原生用例要求桌面端「窗口就绪后 10 秒内退出」。在 Linux 上退出只要 0.1–0.35 秒，到了 macOS 的 CI 上它失败了：10 秒到时 app 还在。app 没有卡死，也不是用例里连着的调试器拖住的。Electron 主进程退出的最后一段，Chromium 会停下来等网络进程自己退出，最多等 10 秒；macOS 的 CI 机器上量到过 12.5 秒才退出的，采样时主线程一直停在这个等待里。结论：「等 app 退出」的上限不能按某台机器上量到的退出时间定，要比这 10 秒长，再按产品自己的退出超时来定，断言的是退出码；退出慢的时候先对主进程采样，不要从日志的时间猜。

关联：`docs/histories/2026-12/20261223-0302-heap-monitor-service.md`（「macOS 上的失败和量测」）。相近的两篇：[给「启动一个程序」定时限，要用它在这台机器上第一次启动的耗时](startup-limits-need-first-launch-numbers.md)、[调试器一直连着的进程：退出时等你断开](attached-debugger-runs-after-process-cleanup.md)。

## 为什么会这样

Electron 主进程退出的最后一段是 Chromium 的 `BrowserMainLoop::ShutdownThreadsAndCleanUp()`。走到这里，app 自己的代码（`before-quit`、`will-quit`、`quit`）都已经跑完。里面按顺序有这几步：

```text
1. Electron 收尾 Node 环境                          ← 有调试器连着，就等在这一步
2. 断开和网络进程的连接，让它自己退出
3. 等网络进程退出，最多 10 秒；到时间就结束所有子进程   ← ProcessHostCleanUp()
4. 等线程池里「退出前必须做完」的任务做完              ← TaskTracker::CompleteShutdown()
5. 进程退出
```

第 3 步在 Chromium 的 `content/browser/browser_process_io_thread.cc`（Electron 45.2.3 用的 Chromium 156）：

```cpp
// This ensures that cookies and cache are flushed to disk on shutdown.
// https://crbug.com/841001
const int kMaxSecondsToWaitForNetworkProcess = 10;
// ...
const bool exited = process.WaitForExitWithTimeout(
    base::Seconds(kMaxSecondsToWaitForNetworkProcess), nullptr);
```

主线程就睡在这个等待里。它等的是另一个进程，app 的代码在这一步什么也做不了。

2026-12-23 量的，从窗口就绪到主进程退出（app 一就绪就自己退出，空的数据目录）：

| 机器 | 不连调试器 | 连着内存采样工具 |
|---|---|---|
| Linux VM（4 核） | 两种合计 0.11–0.35 秒 | |
| macOS x64 的 CI runner | 两种合计 0.33–1.46 秒 | |
| macOS arm64 的 CI runner | 24 次，0.47–5.4 秒，4 次在 2 秒以上 | 62 次，0.44–12.5 秒，11 次在 2 秒以上 |

arm64 上对 2 秒以上的退出采样，取到调用栈的 6 次里 5 次主线程停在第 3 步（其中 4 次整段采样都在里面），包括一次不连调试器的；另一次只采到最后几十毫秒，在第 4 步。最长的两次，从调试器断开到进程退出是 11.2 和 11.6 秒，和「第 3 步等满 10 秒，加上其余的步骤」对得上。

网络进程那几秒在做什么没有查明（没有采到它）。Chromium 的注释说这段等待是为了让它把 cookie 和缓存写到磁盘上。量到慢的都是 CI 的 runner，前面几步刚装完依赖、构建完；是不是磁盘忙造成的没有验证，真实的 Mac 上这一段多长也没有量过。

## 几个会猜错的解释

1. **「是连着的调试器拖住的。」** 连着调试器的进程退出前确实要等调试器断开，第一个怀疑的就是它。但日志里调试器 8 秒前已经断开，不连调试器的退出里也有 5.4 秒的。等调试器是上面的第 1 步，等网络进程是第 3 步。
2. **「主进程早退出了，是子进程还拿着输出管道，所以 `close` 来得晚。」** 把子进程对象的 `exit` 和 `close` 分开记时间：58 次里两者相差不超过 9 毫秒。晚的是主进程自己。
3. **「主进程在做同步的磁盘读写。」** 采样出来，主线程整段都在睡眠。
4. **「本机退出只要 0.3 秒，10 秒有三十倍的余量。」** 余量要和第 3 步的上限比，不是和本机量到的时间比。本机整个退出只要 0.3 秒，第 3 步在这里几乎不花时间，所以本机量不出它。

## 稳定的做法

- **上限按两个数定：Chromium 的 10 秒，和产品自己的退出超时。** 桌面端退出时等本机服务进程，35 秒后放弃并以退出码 1 退出（`apps/desktop/src/main/main-lifecycle.ts` 的 `quitDesktop`）。`scripts/test/platform.test.mjs` 里带着内存采样工具退出的两条用例等 30 秒：比量到的最慢一次（12.5 秒）长一倍多，又在 35 秒之内，「服务进程被拖住」仍然会让用例失败。
- **断言退出码，不断言退出有多快。** 用例要看的是「以 0 退出」。真要看退出速度，量自己的代码那一段（从请求退出到 `quit` 事件），不要把 Chromium 的这一段算进去。
- **上限旁边写上它是怎么来的。** 只写一个「30 秒」，下一个人会把它当成随手取的数改回去。

## 退出慢的时候怎么查

不要从日志的时间戳猜，直接看主线程停在哪。macOS 的 CI runner 上可以这样做：

```text
主进程就绪 1.5 秒后还在跑
  → /usr/bin/sample <主进程 pid> 2 2 -mayDie -file main-sample.txt     采样 2 秒
  → 把文件存成 artifact
```

报告里 Electron Framework 的帧只有地址，发布的二进制不带符号。Electron 每个版本都发布对应的符号文件（`electron-v<版本>-darwin-arm64-symbols.zip`，Breakpad 格式）：

1. 报告的 Binary Images 一段给出 Electron Framework 的加载地址和 UUID；UUID 要和符号文件的模块 ID 对上。
2. 用「帧的地址 − 加载地址」去查符号文件里的 `FUNC` 行。

这次换出来的主线程：

```text
content::BrowserMainRunnerImpl::Shutdown()
  content::BrowserMainLoop::ShutdownThreadsAndCleanUp()
    content::BrowserProcessIOThread::ProcessHostCleanUp()
      base::Process::WaitForExitWithTimeout()
        usleep
```

拿到函数名，再去读 Chromium 对应版本的源码。版本号在 Electron 仓库对应 tag 的 `DEPS` 里（`chromium_version`）。

`sample` 自己起来要一会儿：13 次里有 7 次，它还没开始采，进程已经退出，报告里没有调用栈。要样本就多跑几次。

## 自检

- 这个「等 app 退出」的上限是怎么来的？比 Chromium 的 10 秒长吗？和产品自己的退出超时是什么关系？
- 用例断言的是退出码，还是退出有多快？
- 说「退出慢是因为 X」之前，对主进程采过样吗？`exit` 和 `close` 分开记过吗？
