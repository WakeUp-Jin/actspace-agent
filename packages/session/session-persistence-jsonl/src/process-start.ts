import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { win32 } from "node:path";

let selfStart: number | undefined;
/** Never infer another process's age from PID existence or a lease heartbeat. */
export function processStartedAt(pid: number): number | undefined {
  if (!Number.isSafeInteger(pid) || pid < 1) return;
  if (pid !== process.pid) return probe(pid);
  // Never mix the local JS time origin with an OS birth time observed by a contender.
  // A failed probe must fail acquisition and may be retried.
  return selfStart ??= probe(pid);
}

function probe(pid: number): number | undefined {
  const run = (file: string, args: string[]) => execFileSync(file, args, {
    // Cold PowerShell startup can exceed two seconds under load. A timeout still fails acquisition.
    encoding: "utf8", timeout: process.platform === "win32" ? 8_000 : 2_000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  }).trim();
  try {
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
      const boot = Number(/^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))?.[1]);
      const time = Math.trunc(1000 * (boot + ticks / Number(run("/usr/bin/getconf", ["CLK_TCK"]))));
      return Number.isSafeInteger(time) && time > 0 ? time : undefined;
    }
    const time = process.platform === "win32"
      ? Number(run(win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"),
        ["-NoProfile", "-NonInteractive", "-Command", `([DateTimeOffset][Diagnostics.Process]::GetProcessById(${pid}).StartTime).ToUnixTimeMilliseconds()`]))
      : Date.parse(run("/bin/ps", ["-p", String(pid), "-o", "lstart="]) + " UTC");
    return Number.isSafeInteger(time) && time > 0 ? time : undefined;
  } catch { return undefined; }
}
