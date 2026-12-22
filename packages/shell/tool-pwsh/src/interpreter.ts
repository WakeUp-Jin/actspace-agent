import { realpath, stat } from "node:fs/promises";
import { dirname, win32 } from "node:path";
import { createNodeSandboxHostPort, pwshRuntimeIssue } from "@actspace/sandbox/node-ports";
import type { SandboxHostPort } from "@actspace/sandbox/types";
import { toolChildEnv } from "@actspace/shared";

export type PowerShell = {
  readonly path: string;
  readonly version: string;
  readonly identity: string;
  readonly fallbackReason?: string;
};

const flags = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"] as const;

/**
 * How long one interpreter may take to report its version. The first Windows PowerShell 5.1 start after boot
 * is the slow one: about 2 s on an idle machine and up to 10 s while the disk is busy, measured on 4-core
 * machines. Later starts take under 1 s.
 */
const PROBE_TIMEOUT_MS = 20_000;

/** An installed interpreter did not start or did not answer in time. Not the same as none being installed. */
export class PowerShellProbeError extends Error {
  override readonly name = "PowerShellProbeError";
}

/** Check only absolute Host installation locations. Never consult a Session's cwd. */
export function candidates(env: NodeJS.ProcessEnv): string[] {
  const locations = [env.ProgramFiles && win32.join(env.ProgramFiles, "PowerShell", "7"),
    ...(env.PATH ?? env.Path ?? "").split(";").map(dir => dir.replace(/^"|"$/g, ""))];
  const paths = new Set<string>();
  for (const location of locations) {
    if (location && /^[a-z]:[\\/]/i.test(location)) paths.add(win32.join(location, "pwsh.exe"));
  }
  paths.add(win32.join(env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"));
  return [...paths];
}

async function identity(path: string): Promise<string | undefined> {
  const file = await stat(path, { bigint: true });
  if (!file.isFile()) return;
  return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(":");
}

export async function unchanged(shell: PowerShell): Promise<boolean> {
  try { return await realpath(shell.path) === shell.path && await identity(shell.path) === shell.identity; }
  catch { return false; }
}

/**
 * Version and runtime probe. Once selected, execution never retries a different binary.
 * Returns undefined when no PowerShell is installed. Rejects with `PowerShellProbeError` when none was selected
 * and an installed one failed its probe: the caller must not answer that with an install hint.
 * Aborting `signal` stops the candidate that is starting and tries no other. What the call then returns or
 * rejects with says nothing about what is installed.
 */
export async function discoverPowerShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  probe: (candidate: string, signal?: AbortSignal) => Promise<PowerShell | undefined> = probeVersion,
  signal?: AbortSignal,
): Promise<PowerShell | undefined> {
  if (platform !== "win32") return;
  let fallbackReason: string | undefined;
  const failures: string[] = [];
  for (const path of candidates(env)) {
    if (signal?.aborted) break;
    let shell: PowerShell | undefined;
    try { shell = await probe(path, signal); }
    catch (error) {
      if (!(error instanceof PowerShellProbeError)) throw error;
      failures.push(error.message);
      fallbackReason ??= error.message;
      continue;
    }
    if (!shell) continue;
    if (/^7\./.test(shell.version)) {
      const issue = await pwshRuntimeIssue(shell.path);
      if (issue) { fallbackReason ??= issue; continue; }
    } else if (!/^5\.1\./.test(shell.version) || win32.basename(path).toLowerCase() !== "powershell.exe") continue;
    return Object.freeze(fallbackReason ? { ...shell, fallbackReason } : shell);
  }
  if (failures.length > 0) throw new PowerShellProbeError(failures.join(" "));
  return undefined;
}

/** Starts the candidate once. Undefined when it is not installed there or is not a PowerShell. Aborting `signal` stops it. */
export async function probeVersion(
  candidate: string, signal?: AbortSignal, timeoutMs = PROBE_TIMEOUT_MS, run: SandboxHostPort["run"] = createNodeSandboxHostPort().run,
): Promise<PowerShell | undefined> {
  try {
    const path = await realpath(candidate);
    const stamp = await identity(path);
    if (!stamp) return;
    const result = await run({
      command: path, cwd: dirname(path), env: toolChildEnv(process.env), timeoutMs, signal,
      args: [...flags, "$PSVersionTable.PSVersion.ToString()"],
    });
    if (result.error) throw new PowerShellProbeError(`${path} could not be checked: ${result.error}.`);
    const version = result.stdout.trim();
    if (result.exitCode === 0 && /^\d+(\.\d+){2,3}$/.test(version)) return { path, version, identity: stamp };
  } catch (error) {
    if (error instanceof PowerShellProbeError) throw error;
    // Unavailable or incomplete installation. Try the next candidate before admission.
  }
}

/** Pass the entire script as one argument, without cmd.exe or temporary script files.
 * Windows PowerShell defaults to the OEM code page; native programs can return a more specific exit code than 1.
 */
export function argv(shell: PowerShell, command: string): string[] {
  const script = [
    "$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
    "$ErrorActionPreference = 'Stop'",
    command,
    "if (!$?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }",
  ].join("\n");
  return [shell.path, ...flags, script];
}
