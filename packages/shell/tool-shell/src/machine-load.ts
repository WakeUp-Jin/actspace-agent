import { execFile } from "node:child_process";
import { cpus, freemem, totalmem } from "node:os";
import { LoadGate, type CommandUsage, type LoadGateHost, type MachineLoad } from "./load-gate.js";

/** `ps` 和 `vm_stat` 最多等这么久；机器卡到这一步时不再为了量它多等。 */
const PROBE_TIMEOUT_MS = 2_000;

function run(command: string, args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(command, [...args], { timeout: PROBE_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout) => resolve(error ? null : stdout));
  });
}

/**
 * `ps -axo pid=,ppid=,rss=,pcpu=` 的输出里，每个根进程连同子孙加起来的开销。
 * rss 的单位是 KiB，pcpu 是百分数（一个核跑满是 100）。
 */
export function treeUsage(psOutput: string, rootPids: readonly number[]): Map<number, CommandUsage> {
  const children = new Map<number, number[]>();
  const own = new Map<number, CommandUsage>();
  for (const line of psOutput.split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 4) continue;
    const pid = Number(fields[0]);
    const parent = Number(fields[1]);
    const rss = Number(fields[2]);
    const cpu = Number(fields[3]);
    if (!Number.isInteger(pid) || !Number.isInteger(parent) || !Number.isFinite(rss) || !Number.isFinite(cpu)) continue;
    own.set(pid, { cpuCores: cpu / 100, rssBytes: rss * 1024 });
    const list = children.get(parent);
    if (list) list.push(pid); else children.set(parent, [pid]);
  }
  const result = new Map<number, CommandUsage>();
  for (const root of rootPids) {
    if (!own.has(root)) continue;
    let cpuCores = 0;
    let rssBytes = 0;
    const seen = new Set<number>();
    const stack = [root];
    while (stack.length > 0) {
      const pid = stack.pop() as number;
      if (seen.has(pid)) continue;
      seen.add(pid);
      const usage = own.get(pid);
      if (usage) { cpuCores += usage.cpuCores; rssBytes += usage.rssBytes; }
      for (const child of children.get(pid) ?? []) stack.push(child);
    }
    result.set(root, { cpuCores, rssBytes });
  }
  return result;
}

/**
 * macOS `vm_stat` 的输出里还能用的内存：空闲、不活跃、预读、可清除的页加起来。
 * `os.freemem()` 在 macOS 上只算空闲页，平时就只有几百 MB，不能拿来判断有没有余量。
 */
export function vmStatAvailableBytes(output: string): number | null {
  const pageSize = Number(/page size of (\d+) bytes/.exec(output)?.[1]);
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null;
  let pages = 0;
  let found = false;
  for (const name of ["Pages free", "Pages inactive", "Pages speculative", "Pages purgeable"]) {
    const count = Number(new RegExp(`^${name}:\\s+(\\d+)\\.?$`, "m").exec(output)?.[1]);
    if (!Number.isFinite(count)) continue;
    pages += count;
    found = true;
  }
  return found ? pages * pageSize : null;
}

type CpuTimes = { readonly idle: number; readonly total: number; readonly at: number };
/** 上一份 CPU 读数比这更旧就不用：隔太久的平均值说明不了现在。 */
const CPU_WINDOW_MAX_MS = 15_000;
const CPU_FIRST_WINDOW_MS = 250;
function cpuTimes(): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus()) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total, at: Date.now() };
}

/** 真机上的时间、采样和负载。`platform` 只给测试换。 */
export function nodeLoadGateHost(platform: NodeJS.Platform = process.platform): LoadGateHost {
  let last: CpuTimes | undefined;
  return {
    now: () => Date.now(),
    totalBytes: totalmem(),
    async sample(rootPids) {
      if (platform === "win32") return null;
      const output = await run("ps", ["-axo", "pid=,ppid=,rss=,pcpu="]);
      return output === null ? null : treeUsage(output, rootPids);
    },
    async machine(): Promise<MachineLoad> {
      // 两次读数之间的空闲比例乘核数。没有上一份读数、或者它太旧，现量一小段。
      let previous = last && Date.now() - last.at <= CPU_WINDOW_MAX_MS ? last : undefined;
      if (!previous) {
        previous = cpuTimes();
        await new Promise((resolve) => setTimeout(resolve, CPU_FIRST_WINDOW_MS));
      }
      const times = cpuTimes();
      last = times;
      const span = times.total - previous.total;
      const idleCores = span > 0 ? ((times.idle - previous.idle) / span) * cpus().length : null;
      if (platform !== "darwin") return { idleCores, availableBytes: freemem() };
      const output = await run("vm_stat", []);
      return { idleCores, availableBytes: output === null ? null : vmStatAvailableBytes(output) };
    },
  };
}

const SHARED = Symbol.for("actspace.shell-tools.load-gate");

/**
 * 整个 Host 进程共用一个门：不同会话、不同 Space 的成员，还有重新加载过的 Harness，排的是同一条队。
 */
export function sharedLoadGate(): LoadGate {
  const holder = globalThis as { [SHARED]?: LoadGate };
  holder[SHARED] ??= new LoadGate(nodeLoadGateHost());
  return holder[SHARED];
}
