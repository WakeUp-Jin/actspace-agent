import type { BrowserWindow } from "electron";

type LifecycleWindow = { on(event: "closed", listener: () => void): unknown };
type Log = (message: string, details?: Record<string, unknown>) => void;

type InstanceApp = {
  requestSingleInstanceLock(): boolean;
  on(event: "second-instance", listener: () => void): unknown;
};

/** Call after setting userData. Reopening a profile should not run the quick-open command or create another Host. */
export function claimDesktopInstance(
  app: InstanceApp,
  getWindow: () => Pick<BrowserWindow, "isMinimized" | "restore" | "show" | "focus"> | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  // Finder already routes normal relaunches to the macOS app. Keep CLI launches unchanged.
  if (platform !== "win32" && platform !== "linux") return true;
  if (!app.requestSingleInstanceLock()) return false;
  app.on("second-instance", () => {
    const win = getWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  return true;
}

export type WindowLifecycleDeps = {
  readonly onClosed: () => void;
};

export function attachWindowLifecycle(win: LifecycleWindow, deps: WindowLifecycleDeps): void {
  win.on("closed", () => {
    deps.onClosed();
  });
}

export type ShutdownStep = readonly [label: string, run: () => unknown];

export function quitDesktop(steps: (startedAt: number) => readonly ShutdownStep[], log: Log, exit: (code: number) => void) {
  const startedAt = performance.now();
  let expired = false;
  const timeout = setTimeout(() => { expired = true; exit(1); }, 35_000);
  void runShutdownSteps(steps(startedAt), log).then(() => {
    clearTimeout(timeout);
    if (!expired) exit(0);
  });
}

/**
 * Run quit-time cleanup in order. A failing step is logged and skipped so later steps
 * still run and the caller always reaches `app.exit`; one throw used to stall quit until the 35 s fallback.
 */
export async function runShutdownSteps(steps: readonly ShutdownStep[], log: Log): Promise<void> {
  for (const [label, run] of steps) {
    try {
      await run();
    } catch (error) {
      log("shutdown step failed", { step: label, ...describeError(error) });
    }
  }
}

type ProcessLike = Pick<NodeJS.EventEmitter, "on" | "off">;

/** The launcher can close its pipe before Electron is ready. Never log that failure back to the pipe. */
export function createStderrWriter(stream: NodeJS.WritableStream): (line: string) => void {
  let listening = false;
  let failed = false;
  return (line) => {
    if (failed || !stream.writable) return;
    if (!listening) {
      listening = true;
      stream.on("error", () => { failed = true; });
    }
    try { stream.write(line); }
    catch { failed = true; }
  };
}

/**
 * Log uncaught exceptions and unhandled rejections from the main process.
 * Exceptions use the monitor event so Electron's default handling stays as is.
 */
export function installProcessErrorLogging(log: Log, target: ProcessLike = process): () => void {
  const onException = (error: unknown, origin: unknown) => {
    log("main process uncaught exception", { origin: String(origin), ...describeError(error) });
  };
  const onRejection = (reason: unknown) => {
    log("main process unhandled rejection", describeError(reason));
  };
  target.on("uncaughtExceptionMonitor", onException);
  target.on("unhandledRejection", onRejection);
  return () => {
    target.off("uncaughtExceptionMonitor", onException);
    target.off("unhandledRejection", onRejection);
  };
}

function describeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) return { error: error.message, stack: error.stack };
  return { error: String(error) };
}
