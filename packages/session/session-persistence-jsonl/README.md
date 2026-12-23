# session-persistence-jsonl

## 修复与单写者

编辑重发的 `rewritePrefix` 先校验原位置和截断点，归档保留旧代次。新文件头的 `historyGeneration` 加一，与前缀和收尾事件一起原子替换。读页直接使用投影持有的文件头。修复断尾沿用原代次。

检查日志保持只读。可写打开只对头部和前缀完整、仅尾行损坏的会话做摘要核对、整份备份和原子替换，然后重新取得写锁。其他损坏保留诊断。

可写打开把日志整份读一遍。拿写锁之前只读文件的最后一个字节：以换行结尾的日志没有坏尾行，不读；不以换行结尾才整份读一遍，决定要不要修。拿到写锁之后读的那一遍给出三样东西：校验过的快照、事件历史（`JsonlEventHistory`）按字节找每条事件用的索引、句柄第一次 `read()` 的返回值。句柄追加过事件或者 `read()` 过一次之后，`read()` 重新读文件。只读打开也只读一遍，它的 `read()` 每次都重新读。`src/test/open-reads.test.ts` 数着这几处读了多少字节。

写锁核对真实目录、进程号、进程启动时间和每次持有的随机编号。心跳不决定接管。持有人不完整、身份不明或清理前已换手时拒绝接管。

持有人必须能读取操作系统提供的启动时间。探测失败不缓存，写者和竞争者使用同一来源。修复坏尾行时先同步整份备份、备份目录及其父目录，再写入并同步修复文件。替换前重新校验原件摘要和锁的归属。

查启动时间要启动一个子进程：Linux 上是 `getconf`，macOS 上是 `ps`，Windows 上是 Windows PowerShell 5.1（每次 0.2 秒上下，开机后头一次 2 秒上下）。`process-start.ts` 有两种问法，跑同一条命令、用同样的时限、同样地读结果：

- `processStartedAtAsync(pid)`：子进程跑的时候不卡住本进程。拿写锁（`SessionWriterLease.acquire`）用它，查自己和查锁上的持有人都是。
- `processStartedAt(pid)`：同步的，留给只能同步调用的地方（后台任务的进程登记、Host 替换旧服务时的轮询）。

问本进程的启动时间时，第一个答案回来之前的几个调用共用一次探测，答案两种问法都记住；探测失败不记，下次再问再查。所以可以提前问一声，让探测和别的准备工作同时进行（`HostAdmin.open` 就是这样做的）。`src/test/process-start.test.ts` 核对这几条，`src/test/process-start-probes.test.ts` 用真的子进程核对两种问法得到同一个数。

写锁和启动时间各有一个单独的入口：`@actspace/session-persistence-jsonl/writer-lease`、`/process-start`。桌面主进程经 [`@actspace/host-lock`](../../host/host-lock/README.md) 在启动时加载这两个文件，所以除 Node 内置模块外，`writer-lease.ts` 只引 `process-start.ts` 和 `@actspace/session-journal/errors`，`process-start.ts` 什么都不引。给它们加别的 import 会把那些模块带进主进程，`host-lock` 的 `load.test.ts` 会失败。

## 日志版本指纹与派生数据

`fingerprint(sessionId)` 给日志现在这个版本起一个名字：文件的 stat 戳加末尾 4 KiB 的摘要，一次 stat、一次读，和日志多长无关。整份读出来的完整快照带着同样的名字。两者相等时，对那份快照 `refresh` 会报 `unchanged`。调用方（会话列表的摘要）用它判断上次算的结果还能不能用。

- 日志不存在、是空的、末尾是半行时返回 null。有断号或坏行的日志，快照不带指纹。
- 本进程的写者开着时，只认这个写者最后一次写完留下的版本；文件被别人改过就返回 null。
- 只读句柄的 `read()` 返回的是打开时的前缀，不带指纹：指纹说的是整个文件。

`readDerived(name)` / `writeDerived(name, content)` 把调用方能重新算出来的文本放在 `cache/<name>.json`：写临时文件再改名，权限 0600，不 fsync。名字只能是小写字母开头的短 id（`layout.ts` 的 `derivedPath`）。读不到、读出来是坏的，都由调用方当作没有。
