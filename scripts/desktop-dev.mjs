#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createWriteStream, unwatchFile, watchFile } from "node:fs";
import { appendFile, link, lstat, mkdir, readdir, readlink, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exitCodeForSignal, startManagedCommand } from "./dev-process-runner.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(scriptPath), "..");
const desktopRoot = join(repoRoot, "apps", "desktop");
const logEnabled = process.argv.includes("--log");
const FORCE_KILL_AFTER_MS = 4_000;
const EXIT_CLEANUP_GRACE_MS = 250;
const stopRequest = join(repoRoot, "logs", ".dev-stop");

let activeCommand;
let requestedSignal;
let forceKillTimer;
let logStream;

function timestampForFile(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function timestampForLog(date = new Date()) {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absoluteOffset = Math.abs(offsetMinutes);
  const offset = `${sign}${String(Math.floor(absoluteOffset / 60)).padStart(2, "0")}${String(absoluteOffset % 60).padStart(2, "0")}`;
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${offset}`;
}

async function removeExpiredLogs(logDir) {
  const cutoff = Date.now() - 2 * 24 * 60 * 60 * 1_000;
  for (const entry of await readdir(logDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^dev-\d{8}-\d{6}\.log$/.test(entry.name)) continue;
    const path = join(logDir, entry.name);
    if ((await stat(path)).mtimeMs < cutoff) await unlink(path);
  }
}

async function replaceLatestLogLink(latestLog, logFile) {
  try {
    const existing = await lstat(latestLog);
    if (existing.isSymbolicLink() && await readlink(latestLog) === basename(logFile)) return;
    await unlink(latestLog);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (process.platform === "win32") {
    // File hard links work on NTFS without Developer Mode or elevation.
    await writeFile(logFile, "", { flag: "a" });
    await link(logFile, latestLog);
  } else {
    await symlink(basename(logFile), latestLog);
  }
}

async function initializeLogging() {
  if (!logEnabled) return;
  const logDir = join(repoRoot, "logs");
  const logFile = join(logDir, `dev-${timestampForFile()}.log`);
  await mkdir(logDir, { recursive: true });
  await removeExpiredLogs(logDir);
  await replaceLatestLogLink(join(logDir, "latest-dev.log"), logFile);
  logStream = createWriteStream(logFile, { flags: "a" });
  logStream.write(`actspace dev log\nstarted_at=${timestampForLog()}\ncommand=pnpm dev\n\n`);
}

function writeOutput(target, chunk) {
  target.write(chunk);
  logStream?.write(chunk);
}

function requestStop(signal) {
  if (requestedSignal) {
    activeCommand?.signal("SIGKILL");
    return;
  }
  requestedSignal = signal;
  activeCommand?.signal(signal);
  forceKillTimer = setTimeout(() => activeCommand?.signal("SIGKILL"), FORCE_KILL_AFTER_MS);
  forceKillTimer.unref();
}

process.on("SIGINT", () => requestStop("SIGINT"));
process.on("SIGTERM", () => requestStop("SIGTERM"));

async function run(command, args, cwd = repoRoot) {
  if (requestedSignal) return { code: exitCodeForSignal(requestedSignal), signal: requestedSignal };
  // Reuse pnpm's JS entry point. Windows cannot spawn a .cmd shim directly.
  if (process.platform === "win32" && command === "pnpm" && process.env.npm_execpath) {
    command = process.execPath;
    args = [process.env.npm_execpath, ...args];
  }
  activeCommand = startManagedCommand({
    command,
    args,
    cwd,
    captureOutput: logEnabled,
    onStdout: (chunk) => writeOutput(process.stdout, chunk),
    onStderr: (chunk) => writeOutput(process.stderr, chunk),
  });
  const completedCommand = activeCommand;
  const result = await completedCommand.completed;
  if (completedCommand.signal("SIGTERM")) {
    await new Promise((resolveWait) => setTimeout(resolveWait, EXIT_CLEANUP_GRACE_MS));
    completedCommand.signal("SIGKILL");
  }
  activeCommand = undefined;
  return result;
}

async function closeLog() {
  if (!logStream) return;
  await new Promise((resolveClose) => logStream.end(resolveClose));
}

async function main() {
  await initializeLogging();
  const phases = [
    ["pnpm", ["--filter", "@actspace/desktop", "run", "build:deps:dev"], repoRoot],
    ["node", ["scripts/package-browser-components.mjs"], repoRoot],
    // Existing dist files are not proof that this invocation compiled successfully.
    ["pnpm", ["--filter", "@actspace/desktop", "run", "build:electron"], repoRoot],
    ["pnpm", [
      "exec",
      "concurrently",
      "-k",
      // Exiting Electron stops all watchers. Their forced exit must not turn a normal close into a failure.
      "--success", "command-dev:electron:run",
      "pnpm:dev:deps",
      "pnpm:dev:client-bundle",
      "pnpm:dev:host-bundles",
      "pnpm:dev:prompts",
      "pnpm:dev:renderer",
      "pnpm:dev:electron:build",
      "pnpm:dev:electron:run",
    ], desktopRoot],
  ];

  let exitCode = 0;
  for (const [command, args, cwd] of phases) {
    const result = await run(command, args, cwd);
    if (requestedSignal) {
      exitCode = exitCodeForSignal(requestedSignal);
      break;
    }
    if (result.code !== 0) {
      exitCode = result.code ?? 1;
      break;
    }
  }

  if (forceKillTimer) clearTimeout(forceKillTimer);
  await closeLog();
  process.exitCode = exitCode;
}

async function start() {
  const windows = process.platform === "win32";
  if (process.argv[2] === "--stop") {
    if (windows) {
      // A checkout can have several dev ports. Only its own launchers know which trees they own.
      await mkdir(dirname(stopRequest), { recursive: true });
      await appendFile(stopRequest, ".");
      console.log("已向本仓库正在运行的开发进程发出停止请求。");
    } else {
      const result = spawnSync("bash", [join(repoRoot, "scripts/kill-dev-ports.sh")], { stdio: "inherit" });
      if (result.error) throw result.error;
      process.exitCode = result.status ?? 1;
    }
    return;
  }
  if (!windows) return main();
  // React only to new requests. Deleting logs or starting up with an old marker is harmless.
  watchFile(stopRequest, { interval: 250, persistent: false }, (current, previous) => {
    if (current.size > previous.size && !requestedSignal) requestStop("SIGTERM");
  });
  try { await main(); } finally { unwatchFile(stopRequest); }
}

void start().catch(async (error) => {
  writeOutput(process.stderr, `${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  if (forceKillTimer) clearTimeout(forceKillTimer);
  await closeLog();
  process.exitCode = 1;
});
