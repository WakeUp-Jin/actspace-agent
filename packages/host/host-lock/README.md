# @actspace/host-lock

读数据目录锁上的持有者记录，判断一个数据目录现在由哪个进程的 Host 持有。桌面主进程和独立服务（`@actspace/agent-host`）共用这一份。

- `readHostOwner(dataRoot)` 读 `host-admin/.writer-lock/owner.json`，返回规范化目录、启动方式、PID、进程启动时间和随机持有号。没有锁时返回 `undefined`。锁不是 Host 写的时抛 `SESSION_WRITER_LOCKED`。记录不完整或读不出来时最多等 1 秒（释放时先删记录再删目录，取锁时先建目录再写记录），还是这样才抛同一个错误。
- `verifyHostOwner(owner)` 在这条记录仍在锁上、且该 PID 的进程启动时间没变时返回 `true`。
- `acquireDesktopLauncher(dataRoot)` 取 `host-launcher/` 上的另一把锁。桌面父进程在子进程崩溃和重启期间一直持有它，同一个数据目录只有一个桌面启动器。
- `hostLockConflict`、`sameHostOwner` 供 `agent-host` 的 `HostAdmin` 抛同一个错误、用同一种比较。

`verifyHostOwner` 和 `acquireDesktopLauncher` 都要查进程启动时间，Windows 上每查一次要启动一次 PowerShell。两处用的都是不卡住进程的问法（`processStartedAtAsync`，见 [`session-persistence-jsonl`](../../session/session-persistence-jsonl/README.md)）：桌面主进程在窗口加载的同时调用它们，同步地查会让窗口在这段时间里停住。`src/test/launcher-probes.test.ts` 在子进程里把这两步走一遍，核对没有同步启动的子进程。

桌面主进程启动时加载这个包，所以它只引 `@actspace/session-persistence-jsonl` 的 `writer-lease`、`process-start` 两个入口和 `@actspace/shared/host-protocol`：除共享契约外一共加载四个文件。改引 JSONL 包的主入口，会话日志、物理存储和插件框架都会进主进程。`src/test/load.test.ts` 在子进程里加载构建产物，核对加载到的正是这四个文件。

运行 `pnpm --filter @actspace/host-lock test`；`load.test.ts` 和 `launcher-probes.test.ts` 读构建产物，改过源码先跑 `pnpm build:deps`。
