import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { app, type BrowserWindow } from "electron";
import { readHostOwner } from "@actspace/agent-host/admin";
import type { DesktopService } from "./service";

// Only the explicitly requested, isolated CI launch uses this one-way report.
// Require an actual round-trip, a live preload bridge, a rendered control and
// a renderer error that reaches the desktop log.
export async function verifyDesktop(window: BrowserWindow, service: DesktopService | undefined, logPath: string): Promise<void> {
  if ((process.platform === "win32" || process.platform === "linux") && !app.hasSingleInstanceLock()) {
    throw new Error("Desktop does not own the desktop profile lock");
  }
  const status = await service?.call("recovery.status", {});
  if (!status || typeof status !== "object" || !("state" in status) || status.state !== "ready") {
    throw new Error("Desktop Host is not ready");
  }
  // ConversationView mounts the composer only after session bootstrap. A chrome
  // button can appear much earlier, while the first list request is still pending.
  let stable = 0;
  for (let i = 0; i < 150; i++) {
    if (await window.webContents.executeJavaScript(`
      document.documentElement.classList.contains("is-electron") &&
      !document.querySelector(".sidebar [role=alert]") &&
      !!document.querySelector("#root main textarea.composer-input:enabled")?.getClientRects().length
    `)) {
      if (++stable >= 5) {
        const page = await service?.call("sessions.browse", { limit: 1 });
        if (!page || typeof page !== "object" || !("items" in page) || !Array.isArray(page.items)) {
          throw new Error("Desktop session list is unavailable");
        }
        const owner = await readHostOwner(process.env.ACTSPACE_HOME!);
        await verifyRendererErrorLog(window, logPath);
        process.send?.({ kind: "desktop-ready", arch: process.arch, renderer: window.webContents.getOSProcessId(), host: owner?.pid });
        return;
      }
    } else stable = 0;
    await delay(200);
  }
  throw new Error("Desktop controls did not render");
}

// The line only appears when both ends are wired: the page prints the stack of
// an uncaught error, and the main process writes the page's console errors.
async function verifyRendererErrorLog(window: BrowserWindow, logPath: string): Promise<void> {
  await window.webContents.executeJavaScript(`window.dispatchEvent(new ErrorEvent("error", { error: new Error("desktop verify probe") }))`);
  for (let i = 0; i < 50; i++) {
    if ((await readFile(logPath, "utf8").catch(() => "")).includes("[uncaught] Error: desktop verify probe")) return;
    await delay(100);
  }
  throw new Error("Renderer error did not reach the desktop log");
}
