// 记录器每 0.5 秒在进程里执行一次的表达式（monitor.mjs 用 Runtime.evaluate 发过去）。
//
// 这里只能调进程收尾之后还安全的接口。Node 进程退出时先清掉自己的内部状态，再等调试器断开。记录器要了
// 「开始等的时候通知一声」（monitor.mjs 的 notifyBeforeExit），进程因此在记录器断开之前仍然执行发过去的表达式：
// 正好在退出那一刻问到的一句，是在内部状态清掉之后执行的。这时调 v8.getHeapStatistics() 这类要读那些状态的接口，
// 进程直接崩溃（Electron 45 上是 SIGSEGV）。process.memoryUsage()、process.cpuUsage() 和 Electron 的
// app.getAppMetrics() 这时还能用。
// scripts/test/platform.test.mjs 里「what the memory recorder asks a process is safe after the process has finished its cleanup」
// 这一条在真实的 app 上核对；要加别的接口，先让它通过。

/** 主进程里执行：所有 Electron 进程的内存 / CPU + 主进程 V8 堆。发的时候带 includeCommandLineAPI，表达式里才能用 require。 */
export const MAIN_PROBE = `(() => {
  const { app } = require("electron");
  const m = process.memoryUsage();
  return JSON.stringify({
    main: { rss: m.rss, heapUsed: m.heapUsed, heapTotal: m.heapTotal, external: m.external, arrayBuffers: m.arrayBuffers },
    processes: app.getAppMetrics().map((p) => ({ pid: p.pid, type: p.type, name: p.name, cpu: p.cpu.percentCPUUsage, workingSetKB: p.memory.workingSetSize, peakKB: p.memory.peakWorkingSetSize })),
  });
})()`;

/** 服务进程里执行：它不是 Electron 管理的进程，app.getAppMetrics() 里没有它，内存和累计 CPU 时间问它自己。 */
export const SERVICE_PROBE = `JSON.stringify({ pid: process.pid, ...process.memoryUsage(), cpuMicros: process.cpuUsage() })`;
