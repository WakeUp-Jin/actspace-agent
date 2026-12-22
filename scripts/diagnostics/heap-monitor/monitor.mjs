// 全程内存记录器。用法见 docs/tools/heap-monitor/README.md：
//   ACTSPACE_INSPECT_MAIN=9229 pnpm dev            # 另一个终端先启动 app，打开调试端口
//   node scripts/diagnostics/heap-monitor/monitor.mjs tmp/heap/<runN> [--wait-new]
// 1. 等主进程 inspector（127.0.0.1:9229）出现，连上后每 500ms 采样一次；界面进程（9230）和本机服务进程（9231）出现后也连上。
// 2. 全程开着 V8 分配采样（含已被 GC 回收的对象），结束时保存，用来回答「谁分配了这么多」。
// 3. 收到 SIGINT / SIGTERM，或者 app 退出时，停止采样并写出全部数据。
import { mkdirSync, createWriteStream, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus } from "node:os";
import { join } from "node:path";
import { MAIN_PROBE, SERVICE_PROBE } from "./probes.mjs";

const outDir = process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? `tmp/heap/run-${Date.now()}`;
mkdirSync(outDir, { recursive: true });
const MAIN_PORT = Number(process.env.ACTSPACE_INSPECT_MAIN ?? 9229), RENDERER_PORT = MAIN_PORT + 1, INTERVAL = 500;
// 和 scripts/run-electron-dev.mjs 一致：单独设了 ACTSPACE_INSPECT_SERVICE 就用它，否则是主进程端口 +2。
const SERVICE_PORT = Number(process.env.ACTSPACE_INSPECT_SERVICE ?? MAIN_PORT + 2);
const samples = createWriteStream(join(outDir, "samples.jsonl"));
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 不用 Node 自带的 WebSocket：它和 Chromium 协商了 permessage-deflate，解压后单条消息超过 4 MB 就直接断开，
// 界面进程的分配采样一导出就超（run5 的 renderer「closed」）。主进程的 Node inspector 不压缩，所以没事。
// 改用 ws，关掉压缩、不限单条大小。
// ws 是 apps/desktop 的依赖，从那里解析，不写死 pnpm 的内部路径。
const WebSocket = createRequire(new URL("../../../apps/desktop/package.json", import.meta.url))("ws");

class Cdp {
  constructor(url, name) { this.url = url; this.name = name; this.nextId = 1; this.pending = new Map(); this.closed = false; this.saving = Promise.resolve(); }
  async open() {
    this.ws = new WebSocket(this.url, { perMessageDeflate: false, maxPayload: 0 });
    await new Promise((resolve, reject) => { this.ws.onopen = resolve; this.ws.onerror = reject; });
    this.ws.onmessage = (message) => {
      const data = JSON.parse(String(message.data));
      const done = this.pending.get(data.id);
      if (done) { this.pending.delete(data.id); done(data); }
      else if (data.method) this.onEvent?.(data.method);
    };
    this.ws.onclose = (event) => { this.closed = true; this.closeInfo = `code ${event.code} ${String(event.reason ?? "")}`.trim(); if (!stopping && !this.released) log(`${this.name}：连接断开（${this.closeInfo}）`); for (const done of this.pending.values()) done({ error: { message: "closed" } }); this.pending.clear(); };
    return this;
  }
  send(method, params = {}, timeoutMs = 60_000) {
    if (this.closed) return Promise.resolve({ error: { message: "closed" } });
    return new Promise((resolve) => {
      const id = this.nextId++;
      const timer = setTimeout(() => { this.pending.delete(id); resolve({ error: { message: "timeout" } }); }, timeoutMs);
      this.pending.set(id, (data) => { clearTimeout(timer); resolve(data); });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  /** 我们自己断开，让对面的进程退出；不是意外断线，不用报。 */
  release() { this.released = true; this.closed = true; this.ws.close(); }
}

async function targets(port) {
  try { return await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json(); } catch { return null; }
}
const SAMPLING = { samplingInterval: 32768, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true };

// 连着调试器的 Node 进程（主进程、服务进程）退出前会一直等调试器断开，终端里停在
// 「Waiting for the debugger to disconnect...」。让它开始等的时候通知一声：这时分配采样还取得到，
// 存下最后一段再断开，它才退得掉。不这样做，退出 app 时主进程会一直停在那里。
// 要了这个通知，Electron 的进程收尾完之后仍然执行发过去的表达式：每次采样问的那一句因此先看进程是不是已经开始退出，见 probes.mjs。
async function notifyBeforeExit(cdp, onExiting) {
  cdp.onEvent = (method) => { if (method === "NodeRuntime.waitingForDisconnect") void onExiting(); };
  await cdp.send("NodeRuntime.notifyWhenWaitingForDisconnect", { enabled: true });
}

let main, renderer, service, stopping = false;
const startedAt = Date.now();

async function connectRenderer() {
  const list = await targets(RENDERER_PORT);
  const page = list?.find((target) => target.type === "page" && !target.url.startsWith("devtools://"));
  if (!page) return;
  renderer = await new Cdp(page.webSocketDebuggerUrl, "renderer").open();
  renderer.url = page.url;
  await renderer.send("HeapProfiler.enable");
  await renderer.send("HeapProfiler.startSampling", SAMPLING);
  log(`界面进程已连接：${page.url}`);
}

// 服务进程会重启（更新插件、改设置之后），也可能比主进程晚起来：连不上或者断了，下一轮再连。
async function connectService() {
  const target = (await targets(SERVICE_PORT))?.[0];
  if (!target?.webSocketDebuggerUrl) return;
  const cdp = await new Cdp(target.webSocketDebuggerUrl, "service").open();
  await notifyBeforeExit(cdp, async () => {
    // 正在收尾时不用管：finish() 会存这一段，记录器退出时连接跟着断开。
    if (stopping) return;
    await saveChunk("service", cdp, false);
    cdp.release();
    log(`服务进程退出，分配采样已保存到第 ${chunkIndex.service} 段；它重启之后会接着录`);
  });
  await cdp.send("HeapProfiler.enable");
  await cdp.send("HeapProfiler.startSampling", SAMPLING);
  service = cdp;
  log(`服务进程已连接：127.0.0.1:${SERVICE_PORT}`);
}

// CPU 和 Electron 的 percentCPUUsage 用同一个单位：占整台机器的百分比，一个线程跑满是 100 / 核数。
const CORES = cpus().length;
let serviceCpu;
function serviceCpuPercent(pid, micros, at) {
  const before = serviceCpu;
  serviceCpu = { pid, micros, at };
  if (!before || before.pid !== pid || at <= before.at) return 0;
  return (micros - before.micros) / ((at - before.at) * 10) / CORES;
}

// 分配采样按段保存：录十几分钟后一次导出，界面进程的采样会大到传输途中连接被关掉（run5）。
// 每段 CHUNK_MS 停一次、存成 <name>-<序号>.heapprofile、立刻重开；分析时把各段合并。
const CHUNK_MS = 60_000;
const chunkIndex = { main: 0, renderer: 0, service: 0 };
// 一条连接上的保存排队做：进程退出的通知可能正好落在定时保存中间。
function saveChunk(name, cdp, restart) {
  if (!cdp) return Promise.resolve(false);
  const saved = cdp.saving.then(async () => {
    if (cdp.closed) return false;
    const result = await cdp.send("HeapProfiler.stopSampling", {}, 120_000);
    if (restart && !cdp.closed) await cdp.send("HeapProfiler.startSampling", SAMPLING);
    if (!result.result?.profile) { log(`${name}：第 ${chunkIndex[name] + 1} 段采样失败 ${JSON.stringify(result.error)}${cdp.closeInfo ? `（${cdp.closeInfo}）` : ""}`); return false; }
    const file = `${name}-${String(++chunkIndex[name]).padStart(3, "0")}.heapprofile`;
    writeFileSync(join(outDir, file), JSON.stringify(result.result.profile));
    return true;
  });
  cdp.saving = saved.catch(() => false);
  return saved;
}

async function finish(reason) {
  if (stopping) return; stopping = true;
  log(`停止记录（${reason}），保存最后一段分配采样…`);
  for (const [name, cdp] of [["main", main], ["renderer", renderer], ["service", service]]) {
    if (!cdp) continue;
    await cdp.saving;
    if (cdp.released) { log(`${name}：分配采样已保存，共 ${chunkIndex[name]} 段`); continue; }
    if (cdp.closed) { log(`${name}：连接已断开，最后一段拿不到（已存 ${chunkIndex[name]} 段）`); continue; }
    if (await saveChunk(name, cdp, false)) log(`${name}：分配采样已保存，共 ${chunkIndex[name]} 段`);
  }
  await new Promise((resolve) => samples.end(resolve));
  log(`数据在 ${outDir}`);
  process.exit(0);
}
process.on("SIGINT", () => void finish("SIGINT"));
process.on("SIGTERM", () => void finish("SIGTERM"));

// --wait-new：现在已经在跑的那个 app 不算，等它退出、新启动的 app 出现后才开始记录（从启动那一刻记起）。
const existing = process.argv.includes("--wait-new") ? (await targets(MAIN_PORT))?.[0]?.id : undefined;
log(existing ? `忽略当前正在运行的 app，等你重启…` : `等待主进程 inspector 127.0.0.1:${MAIN_PORT} …`);
for (;;) {
  const list = await targets(MAIN_PORT);
  if (list?.[0]?.webSocketDebuggerUrl && list[0].id !== existing) { main = await new Cdp(list[0].webSocketDebuggerUrl, "main").open(); break; }
  await sleep(300);
}
await notifyBeforeExit(main, () => finish("app 已退出"));
await main.send("HeapProfiler.enable");
await main.send("HeapProfiler.startSampling", SAMPLING);
log("主进程已连接，开始记录");

// 问一句。进程回 null 就是它已经开始退出（见 probes.mjs）：之后不再问它，等它的退出通知。
async function ask(cdp, expression, commandLineAPI, askedAt) {
  if (!cdp || cdp.closed || cdp.exiting) return undefined;
  const result = await cdp.send("Runtime.evaluate", { expression, includeCommandLineAPI: commandLineAPI, returnByValue: true }, 30_000);
  const value = result.result?.result?.value;
  if (value === null) cdp.exiting = true;
  return { result, value, lagMs: Date.now() - askedAt, at: Date.now() };
}

let lastPrint = 0, lastChunk = Date.now();
while (!stopping) {
  const tick = Date.now();
  if (main.closed) { await finish("app 已退出"); break; }
  if (main.exiting) { await sleep(INTERVAL); continue; }
  if (tick - lastChunk >= CHUNK_MS) {
    lastChunk = tick;
    await saveChunk("main", main, true);
    if (renderer && !renderer.closed) await saveChunk("renderer", renderer, true);
    if (service && !service.closed) await saveChunk("service", service, true);
  }
  if ((!renderer || renderer.closed) && tick - startedAt > 0) await connectRenderer().catch(() => undefined);
  if (!service || service.closed) await connectService().catch(() => undefined);
  // 两个进程同时问：一边的线程忙，不拖慢另一边的读数。
  const evalStart = Date.now();
  const [probe, serviceProbe] = await Promise.all([ask(main, MAIN_PROBE, true, evalStart), ask(service, SERVICE_PROBE, false, evalStart)]);
  if (stopping) break;
  if (main.closed) { await finish("app 已退出"); break; }
  if (main.exiting) { log("主进程开始退出，不再采样，等它收尾…"); continue; }
  // 主线程忙的时候这个往返会变长：它近似「主进程事件循环被占住多久」。服务进程的同理。
  const mainLagMs = probe.lagMs;
  const row = { t: tick - startedAt, mainLagMs, ...(probe.value ? JSON.parse(probe.value) : { error: JSON.stringify(probe.result.error ?? probe.result.result?.exceptionDetails?.text) }) };
  if (renderer && !renderer.closed) {
    const usage = await renderer.send("Runtime.getHeapUsage", {}, 5_000);
    if (usage.result) row.renderer = { heapUsed: usage.result.usedSize, heapTotal: usage.result.totalSize };
  }
  if (typeof serviceProbe?.value === "string") {
    const { cpuMicros, ...memory } = JSON.parse(serviceProbe.value);
    row.service = { ...memory, cpu: serviceCpuPercent(memory.pid, cpuMicros.user + cpuMicros.system, serviceProbe.at) };
    row.serviceLagMs = serviceProbe.lagMs;
  }
  samples.write(JSON.stringify(row) + "\n");
  if (tick - lastPrint > 10_000 && row.processes) {
    lastPrint = tick;
    const total = (row.processes.reduce((sum, p) => sum + p.workingSetKB, 0) * 1024 + (row.service?.rss ?? 0)) / 1048576;
    const heap = (bytes) => bytes === undefined ? "—" : (bytes / 1048576).toFixed(0) + "MB";
    log(`总 ${total.toFixed(0)}MB · 主进程堆 ${heap(row.main.heapUsed)} · 界面堆 ${heap(row.renderer?.heapUsed)} · 服务进程堆 ${heap(row.service?.heapUsed)} · 主线程延迟 ${mainLagMs}ms`);
  }
  await sleep(Math.max(0, INTERVAL - (Date.now() - tick)));
}
