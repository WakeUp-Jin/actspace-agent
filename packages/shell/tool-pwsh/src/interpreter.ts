import { realpath, stat } from "node:fs/promises";
import { dirname, win32 } from "node:path";
import { createNodeSandboxHostPort, pwshRuntimeIssue } from "@actspace/sandbox/node-ports";
import { toolChildEnv } from "@actspace/shared";

export type PowerShell = {
  readonly path: string;
  readonly version: string;
  readonly identity: string;
  readonly fallbackReason?: string;
};

const flags = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"] as const;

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

/** Version and runtime probe at plugin activation. Once selected, execution never retries a different binary. */
export async function discoverPowerShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  probe = probeVersion,
): Promise<PowerShell | undefined> {
  if (platform !== "win32") return;
  let fallbackReason: string | undefined;
  for (const path of candidates(env)) {
    const shell = await probe(path);
    if (!shell) continue;
    if (/^7\./.test(shell.version)) {
      const issue = await pwshRuntimeIssue(shell.path);
      if (issue) { fallbackReason ??= issue; continue; }
    } else if (!/^5\.1\./.test(shell.version) || win32.basename(path).toLowerCase() !== "powershell.exe") continue;
    return Object.freeze(fallbackReason ? { ...shell, fallbackReason } : shell);
  }
  return undefined;
}

async function probeVersion(candidate: string): Promise<PowerShell | undefined> {
  try {
    const path = await realpath(candidate);
    const stamp = await identity(path);
    if (!stamp) return;
    const result = await createNodeSandboxHostPort().run({
      command: path, cwd: dirname(path), env: toolChildEnv(process.env), timeoutMs: 5_000,
      args: [...flags, "$PSVersionTable.PSVersion.ToString()"],
    });
    const version = result.stdout.trim();
    if (result.exitCode === 0 && !result.error && /^\d+(\.\d+){2,3}$/.test(version)) return { path, version, identity: stamp };
  } catch { /* Unavailable or incomplete installation. Try the next candidate before admission. */ }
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
