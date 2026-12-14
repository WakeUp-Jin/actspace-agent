import { spawn } from "node:child_process";
import { join } from "node:path";

const SIGNAL_EXIT_CODES = {
  SIGINT: 130,
  SIGTERM: 143,
};

export function exitCodeForSignal(signal) {
  return SIGNAL_EXIT_CODES[signal] ?? 1;
}

export function signalProcessTree(pid, signal) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  if (process.platform === "win32") {
    const args = ["/pid", String(pid), "/T"];
    if (signal === "SIGKILL") args.push("/F");
    const killer = spawn(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), args, { stdio: "ignore", windowsHide: true });
    killer.on("error", error => console.error("Cannot stop the Windows dev process tree:", error.message));
    killer.unref();
    return true;
  }
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    // macOS can report EPERM after a detached launcher exits even when there is
    // no longer an owned process in the group that this runner can signal.
    if (error?.code === "ESRCH" || error?.code === "EPERM") return false;
    throw error;
  }
}

export function startManagedCommand({
  command,
  args = [],
  cwd,
  env = process.env,
  captureOutput = false,
  onStdout,
  onStderr,
}) {
  const child = spawn(command, args, {
    cwd,
    env,
    detached: process.platform !== "win32",
    stdio: captureOutput ? ["inherit", "pipe", "pipe"] : "inherit",
    windowsHide: true,
  });

  if (captureOutput) {
    child.stdout?.on("data", (chunk) => onStdout?.(chunk));
    child.stderr?.on("data", (chunk) => onStderr?.(chunk));
  }

  const completed = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });

  return {
    pid: child.pid,
    completed,
    signal(signal) {
      if (process.platform === "win32" && (child.exitCode !== null || child.signalCode !== null)) return false;
      return child.pid ? signalProcessTree(child.pid, signal) : false;
    },
  };
}
