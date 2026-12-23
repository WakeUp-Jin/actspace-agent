// 记录器每 0.5 秒在进程里执行一次的表达式（monitor.mjs 用 Runtime.evaluate 发过去）。
//
// 每一句都以 UNLESS_EXITING 开头：进程开始退出之后，这一句什么接口都不调，直接回 null；记录器收到 null 就不再问它。
//
// 原因：记录器要进程退出前通知它一声，好存下最后一段分配采样（monitor.mjs 的 notifyBeforeExit）。要了这个通知，
// Electron 的进程（主进程，以及 ELECTRON_RUN_AS_NODE 启动的服务进程）清掉 Node 的内部状态之后、等调试器断开的
// 这段时间里，仍然执行调试器发过去的表达式。正好在退出那一刻问到的一句就是这样执行的。它要是调了读那些状态的
// 接口，进程直接崩溃，不是抛错（Electron 45 上 v8.getHeapStatistics() 是 SIGSEGV）。哪些接口读那些状态，从外面
// 看不出来，升级 Electron 也可能变，所以不去挑「那时还安全的接口」，而是让进程自己记下「已经开始退出」：
// 'exit' 事件在清内部状态之前发出，第一次执行这一句时挂上监听。
// 挂上监听之前就已经开始退出的进程不在保护之内（记录器刚连上，进程正好退出）。
//
// scripts/test/platform.test.mjs 里「the memory recorder stops measuring a process once the process has begun to exit」
// 在真实的 app 上、等进程收尾完之后问一遍来核对。
const UNLESS_EXITING = `
  const state = process[Symbol.for("actspace.heap-monitor")] ??= (() => {
    const state = { exiting: false };
    process.once("exit", () => { state.exiting = true; });
    return state;
  })();
  if (state.exiting) return null;`;

/** 主进程里执行：所有 Electron 进程的内存 / CPU + 主进程 V8 堆。发的时候带 includeCommandLineAPI，表达式里才能用 require。 */
export const MAIN_PROBE = `(() => {${UNLESS_EXITING}
  const { app } = require("electron");
  const m = process.memoryUsage();
  return JSON.stringify({
    main: { rss: m.rss, heapUsed: m.heapUsed, heapTotal: m.heapTotal, external: m.external, arrayBuffers: m.arrayBuffers },
    processes: app.getAppMetrics().map((p) => ({ pid: p.pid, type: p.type, name: p.name, cpu: p.cpu.percentCPUUsage, workingSetKB: p.memory.workingSetSize, peakKB: p.memory.peakWorkingSetSize })),
  });
})()`;

/** 服务进程里执行：它不是 Electron 管理的进程，app.getAppMetrics() 里没有它，内存和累计 CPU 时间问它自己。 */
export const SERVICE_PROBE = `(() => {${UNLESS_EXITING}
  return JSON.stringify({ pid: process.pid, ...process.memoryUsage(), cpuMicros: process.cpuUsage() });
})()`;
