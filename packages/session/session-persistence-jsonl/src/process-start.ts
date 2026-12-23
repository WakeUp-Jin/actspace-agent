import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { win32 } from "node:path";

let selfStart: number | undefined;
let selfProbe: Promise<number | undefined> | undefined;
/** Never infer another process's age from PID existence or a lease heartbeat. */
export function processStartedAt(pid: number): number | undefined {
  if (!Number.isSafeInteger(pid) || pid < 1) return;
  if (pid !== process.pid) return probe(pid);
  // Never mix the local JS time origin with an OS birth time observed by a contender.
  // A failed probe must fail acquisition and may be retried.
  return selfStart ??= probe(pid);
}

/**
 * The same answer, without blocking this process while the child process that finds it runs.
 * On Windows that child is a PowerShell, and the desktop main process asks while its window loads.
 */
export async function processStartedAtAsync(pid: number): Promise<number | undefined> {
  if (!Number.isSafeInteger(pid) || pid < 1) return;
  if (pid !== process.pid) return probeAsync(pid);
  if (selfStart !== undefined) return selfStart;
  // Whoever asks before the first answer arrives shares its probe; a failed one is not kept.
  selfProbe ??= probeAsync(pid).finally(() => { selfProbe = undefined; });
  const time = await selfProbe;
  return selfStart ??= time;
}

type Query = { readonly file: string; readonly args: string[]; time(output: string): number };
/** What to run for a process and how to read the answer. Both probes use it, so they cannot disagree. */
function query(pid: number): Query {
  if (process.platform === "linux") {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
    const boot = Number(/^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))?.[1]);
    return { file: "/usr/bin/getconf", args: ["CLK_TCK"], time: hertz => Math.trunc(1000 * (boot + ticks / Number(hertz))) };
  }
  if (process.platform === "win32") {
    return {
      file: win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"),
      args: ["-NoProfile", "-NonInteractive", "-Command", `([DateTimeOffset][Diagnostics.Process]::GetProcessById(${pid}).StartTime).ToUnixTimeMilliseconds()`],
      time: Number,
    };
  }
  return { file: "/bin/ps", args: ["-p", String(pid), "-o", "lstart="], time: output => Date.parse(output + " UTC") };
}
const options = () => ({
  // Cold PowerShell startup can exceed two seconds under load. A timeout still fails acquisition.
  encoding: "utf8", timeout: process.platform === "win32" ? 8_000 : 2_000, windowsHide: true, env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
} as const);
const valid = (time: number) => Number.isSafeInteger(time) && time > 0 ? time : undefined;

function probe(pid: number): number | undefined {
  try {
    const { file, args, time } = query(pid);
    return valid(time(execFileSync(file, args, { ...options(), stdio: ["ignore", "pipe", "ignore"] }).trim()));
  } catch { return undefined; }
}

async function probeAsync(pid: number): Promise<number | undefined> {
  try {
    const { file, args, time } = query(pid);
    const output = await new Promise<string>((resolve, reject) => {
      execFile(file, args, options(), (error, stdout) => { if (error) reject(error); else resolve(stdout); });
    });
    return valid(time(output.trim()));
  } catch { return undefined; }
}
