import { execFile, spawn } from "node:child_process";
import { accessSync, constants, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { getPriority, homedir, release, setPriority } from "node:os";
import { basename, dirname, isAbsolute, join, toNamespacedPath } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { homePath } from "@actspace/shared";
import type { HostProcess, HostProcessExit, HostProcessSpec, OutputChunk, SandboxHostPort } from "./types.js";

export function canonicalScratchRoot(tmpRoot: string): string {
  mkdirSync(tmpRoot, { recursive: true, mode: 0o700 });
  return realpathSync.native(tmpRoot);
}

/** Only two path components per lookup, independent of transcript size. Never follow a
 * redirected scripts root or session directory when preparing a writable mount. */
export function sessionScriptDirectory(tmpRoot: string, sessionId: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(sessionId)) throw new Error("Invalid scratch Session id");
  let path = tmpRoot;
  for (const part of ["scripts", sessionId]) {
    path = join(path, part);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info) mkdirSync(path, { recursive: true, mode: 0o700 });
    if (!(info ?? lstatSync(path)).isDirectory() || realpathSync.native(path) !== path) throw new Error("Invalid scratch directory");
  }
  return path;
}

/** Activation and staging must agree about the files next to a PowerShell 7 executable. */
export async function pwshRuntimeIssue(exe: string): Promise<string | undefined> {
  if (basename(exe).toLowerCase() !== "pwsh.exe") return "Unexpected pwsh executable name.";
  for (const file of ["pwsh.dll", "pwsh.runtimeconfig.json", "pwsh.deps.json", "System.Management.Automation.dll"]) {
    const entry = await lstat(join(dirname(exe), file)).catch(() => undefined);
    if (!entry?.isFile()) return `Incomplete pwsh runtime: missing or invalid ${file}.`;
  }
}

/** Host side of the sandbox: spawning and process-group signals. Whether to sandbox is decided in the Harness. */
export function createNodeSandboxHostPort(options: { readonly pythonShim?: string; readonly appContainerPath?: string; readonly windowsSandboxPath?: string; readonly nonoPath?: string; readonly inherited?: boolean; /** The Host's home directory; the secrets file under it becomes unreadable inside the sandbox. */ readonly dataRoot?: string } = {}): SandboxHostPort {
  const version = release();
  const build = process.platform === "win32" ? Number(version.split(".")[2]) : NaN;
  return Object.freeze({
    platform: process.platform,
    system: Object.freeze({ release: version, arch: process.arch, ...(Number.isInteger(build) ? { build } : {}) }),
    homeDir: homedir(),
    ...options.dataRoot === undefined ? {} : { secretsPath: homePath(options.dataRoot, "secrets") },
    resources: Object.freeze({
      ...(options.pythonShim === undefined ? {} : { pythonShim: options.pythonShim }),
      ...(options.appContainerPath === undefined ? {} : { appContainerPath: options.appContainerPath }),
      ...(options.nonoPath === undefined ? {} : { nonoPath: options.nonoPath }),
      ...(options.windowsSandboxPath === undefined ? {} : { windowsSandboxPath: options.windowsSandboxPath }),
    }),
    ...options.inherited ? { inherited: true as const } : {},
    spawn: spawnHostProcess,
    run: runBounded,
  });
}

/**
 * The first candidate that is an executable file. Hosts list only our pinned nono (packaged resource, or in
 * development `ACTSPACE_NONO_PATH` and the repo's fetched copy); a nono on PATH is never considered.
 */
export function findBundledNono(candidates: readonly (string | undefined)[]): string | undefined {
  return candidates.find((candidate): candidate is string => candidate !== undefined && isAbsolute(candidate) && isExecutableFile(candidate));
}

/** Where `pnpm sandbox:fetch-nono` puts the pinned build for this machine. */
export function repoNonoPath(repoRoot: string, platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  return join(repoRoot, "dist", "sandbox-components", `${platform}-${arch}`, "nono");
}

function isExecutableFile(path: string): boolean {
  try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
}

const runTaskkill = promisify(execFile);

// Windows has no exec(2). A waiting Node parent remains the root of the recorded process tree.
// The command and arguments are separate argv entries and never interpolated into the program.
const windowsLauncher = `
  let receipt = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", part => { receipt += part; });
  process.stdin.on("end", () => {
    if (receipt.trim() !== "go") return process.exit(1);
    const child = require("node:child_process").spawn(process.argv[1], process.argv.slice(2), {
      stdio: ["ignore", "inherit", "inherit"], windowsHide: true
    });
    child.on("error", error => { console.error(error.message); process.exitCode = 1; });
    child.on("close", code => { process.exitCode = code ?? 1; });
  });
`;

// This is a native executable next to the built module, not a Vite asset.
const jobPath = process.platform === "win32" && process.arch === "x64" && import.meta.url?.startsWith("file:")
  ? join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "actspace-job.exe") : undefined;

export function spawnHostProcess(spec: HostProcessSpec): HostProcess {
  const group = process.platform !== "win32";
  // EOF before the durable receipt means the parent died. exec keeps both pid and pgid.
  const gate = spec.beforeStart;
  // On Windows the process tree can grow while taskkill enumerates it. Use an owned
  // job for tracked commands and for Git Bash, whose launcher forks during startup.
  const job = jobPath && isAbsolute(spec.command) && (gate || /[\\/]bash\.exe$/i.test(spec.command))
    && isExecutableFile(jobPath) ? jobPath : undefined;
  const command = job ?? (!gate ? spec.command : group ? "/bin/sh" : process.execPath);
  // On macOS, set nice in the gated process just before exec, independent of when
  // the waiting shell starts. nice takes a relative increment. Never raise priority.
  const increment = gate && process.platform === "darwin" && spec.nice !== undefined
    ? Math.max(0, spec.nice - getPriority()) : undefined;
  const args = job ? [spec.command, ...spec.args] : !gate ? [...spec.args] : group
    ? ["-c", 'read -r ready && [ "$ready" = go ] && exec "$@" </dev/null', "launch",
      ...(increment ? ["/usr/bin/nice", "-n", String(increment), "--"] : []), spec.command, ...spec.args]
    : ["-e", windowsLauncher, "--", spec.command, ...spec.args];
  const env = gate && !group && process.versions.electron ? { ...spec.env, ELECTRON_RUN_AS_NODE: "1" } : spec.env;
  const cwd = !group && spec.cwd.length >= 260 ? toNamespacedPath(spec.cwd) : spec.cwd;
  const child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: group, windowsHide: true });
  child.stdin.on("error", () => { /* The child was stopped while waiting. */ });
  if (increment === undefined && spec.nice !== undefined && child.pid !== undefined) {
    try { setPriority(child.pid, spec.nice); } catch { /* Already gone, or the Host runs lower than this: keep what it has. */ }
  }
  const listeners = new Set<(chunk: OutputChunk) => void>();
  const forward = (stream: OutputChunk["stream"]) => {
    const decoder = new StringDecoder("utf8");
    const emit = (text: string) => { if (text) for (const listener of listeners) listener({ stream, text }); };
    // Windows may report ENOTCONN on both pipes after a spawn error. The child reports the launch failure.
    child[stream].on("error", (error) => {
      if (child.pid === undefined) return;
      for (const listener of listeners) listener({ stream: "stderr", text: `${stream}: ${error.message}\n` });
    });
    child[stream].on("data", (value: Buffer) => emit(decoder.write(value)));
    child[stream].on("end", () => emit(decoder.end()));
  };
  forward("stdout");
  forward("stderr");
  let startError: string | undefined;
  child.once("error", (error) => { startError = error.message; });
  const registered = gate && child.pid !== undefined ? gate(child.pid).then(clean => {
    child.stdin.end("go\n");
    return clean;
  }, error => {
    startError = String(error);
    child.stdin.end();
  }) : undefined;
  if (!registered) child.stdin.end(job ? "go\n" : undefined);
  let pendingKill: Promise<void> | undefined;
  const exited = new Promise<HostProcessExit>((resolveExit) => {
    child.once("close", async (exitCode, signal) => {
      // taskkill may still be terminating descendants when the leader closes.
      await pendingKill;
      const clean = await registered;
      if (clean) await clean().catch(() => undefined);
      resolveExit({ exitCode, signal, ...(startError === undefined ? {} : { startError }) });
    });
  });
  const alive = () => child.exitCode === null && child.signalCode === null;
  const signalGroup = (signal: "SIGTERM" | "SIGKILL") => {
    if (!group && !job && child.pid && alive()) {
      // /F is used for both signals. Share an in-flight request on immediate escalation.
      const pid = child.pid;
      pendingKill ??= runTaskkill(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
        ["/T", "/F", "/PID", String(pid)], { windowsHide: true, timeout: 5000 })
        .then(() => {}, () => {
          // A restricted Host may be unable to enumerate the tree. Still stop the owned child.
          try { if (alive()) child.kill(signal); } catch { /* Check for residue after signalling. */ }
        }).finally(() => { pendingKill = undefined; });
      return;
    }
    try {
      if (group && child.pid !== undefined) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch { /* Already gone or inaccessible. Check for residue after signalling. */ }
  };
  const groupAlive = () => {
    if (!group || child.pid === undefined) return alive();
    try { process.kill(-child.pid, 0); return true; }
    catch { return false; }
  };
  return Object.freeze({
    pid: child.pid,
    onOutput: (listener: (chunk: OutputChunk) => void) => { listeners.add(listener); },
    exited,
    signalGroup, groupAlive,
    get pendingSignal() { return pendingKill; },
  });
}

async function runBounded(spec: HostProcessSpec & { readonly timeoutMs: number; readonly signal?: AbortSignal }): Promise<{ readonly exitCode: number | null; readonly stdout: string; readonly stderr: string; readonly error?: string }> {
  if (spec.signal?.aborted) return { exitCode: null, stdout: "", stderr: "", error: "cancelled" };
  const child = spawnHostProcess(spec);
  let stdout = "";
  let stderr = "";
  child.onOutput((chunk) => { if (chunk.stream === "stdout") stdout += chunk.text; else stderr += chunk.text; });
  let stopped: string | undefined;
  const stop = (reason: string) => { stopped ??= reason; child.signalGroup("SIGKILL"); };
  // exited waits for pendingKill even if the probe closes before taskkill.
  const timer = setTimeout(() => stop(`timed out after ${spec.timeoutMs}ms`), spec.timeoutMs);
  timer.unref?.();
  const cancel = () => stop("cancelled");
  spec.signal?.addEventListener("abort", cancel, { once: true });
  const exit = await child.exited.finally(() => { clearTimeout(timer); spec.signal?.removeEventListener("abort", cancel); });
  const error = exit.startError ?? stopped;
  return { exitCode: exit.exitCode, stdout, stderr, ...(error === undefined ? {} : { error }) };
}
