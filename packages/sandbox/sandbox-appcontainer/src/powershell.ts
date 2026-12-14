import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, win32 } from "node:path";

const flags = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"];

export function interpreter(argv: readonly string[]) {
  if (argv.length !== 6 || !win32.isAbsolute(argv[0]) || flags.some((flag, i) => flag !== argv[i + 1]) || argv[5].includes("\0")) {
    throw new Error("AppContainer requires a PowerShell script.");
  }
  const inbox = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  if (argv[0].toLowerCase() === inbox.toLowerCase()) return "5";
  if (win32.basename(argv[0]).toLowerCase() === "pwsh.exe" && /^[a-z]:\\/i.test(argv[0])) return "7";
  throw new Error("Unsupported AppContainer interpreter.");
}

// Portable installations need not be readable by an AppContainer. Copy the runtime,
// never granting the profile access to the Host installation or the rest of its PATH.
export async function stageRuntime(exe: string, base: string) {
  const source = dirname(exe);
  if (!isAbsolute(source) || basename(exe).toLowerCase() !== "pwsh.exe" ||
      (await realpath(exe)).toLowerCase() !== exe.toLowerCase()) throw new Error("Unexpected pwsh installation.");
  for (const file of ["pwsh.dll", "pwsh.runtimeconfig.json", "pwsh.deps.json", "System.Management.Automation.dll"]) {
    if (!(await lstat(join(source, file))).isFile()) throw new Error("Incomplete pwsh runtime.");
  }
  let bytes = 0;
  let count = 0;
  async function copy(from: string, to: string, depth: number) {
    if (depth > 12 || ++count > 4096) throw new Error("Too many pwsh runtime files.");
    const info = await lstat(from);
    if (info.isDirectory()) {
      await mkdir(to);
      for (const file of await readdir(from)) {
        if (depth === 0 && !/^(?:pwsh\.exe|pwsh\.(deps|runtimeconfig)\.json|.+\.dll|Modules|en-US)$/i.test(file)) continue;
        if (depth === 1 && basename(from) === "Modules" && !/^Microsoft\.PowerShell\.(Management|Utility|Security|Host|Archive)$/i.test(file)) continue;
        await copy(join(from, file), join(to, file), depth + 1);
      }
    } else {
      bytes += info.size;
      if (!info.isFile() || bytes > 320 * 1024 * 1024) throw new Error("Unsafe or oversized pwsh runtime.");
      await copyFile(from, to, constants.COPYFILE_EXCL);
    }
  }
  await copy(source, join(base, "tools"), 0);
}
