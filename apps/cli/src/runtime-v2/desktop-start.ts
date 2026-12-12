import type { DesktopHostStartupResult } from "@actspace/shared/host-protocol";

// This module is the first CLI dependency. Do not load the runtime before
// watching the pipe: the parent may die while the module graph is loading.
function watchParent(): { token: Promise<string | undefined>; signal: AbortSignal; report(result: DesktopHostStartupResult): Promise<void> } {
  const controller = new AbortController();
  const signal = controller.signal;
  process.once("disconnect", () => controller.abort());
  if (!process.connected) controller.abort();
  const token = new Promise<string | undefined>(resolve => {
    if (signal.aborted) return resolve(undefined);
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
    process.once("message", value => {
      if (value && typeof value === "object" && "kind" in value && value.kind === "start" &&
          "token" in value && typeof value.token === "string" && value.token.length >= 32 && value.token.length <= 512)
        resolve(value.token);
      else resolve(undefined);
    });
  });
  const report = (result: DesktopHostStartupResult) => new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    if (!process.connected || !process.send) return reject(new Error("Desktop disconnected"));
    process.send(result, error => error ? reject(error) : resolve());
  });
  return { token, signal, report };
}
export const desktopStart: ReturnType<typeof watchParent> | undefined = process.argv[2] === "host" && process.argv[3] === "serve" && process.argv.includes("--desktop") ? watchParent() : undefined;
