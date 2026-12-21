import { readFile } from "node:fs/promises";
import { Session } from "node:inspector";
import { setTimeout as delay } from "node:timers/promises";
import { app, type BrowserWindow } from "electron";
import { readHostOwner } from "@actspace/agent-host/admin";
import type { DesktopService } from "./service";

// Only the explicitly requested, isolated CI launch uses this one-way report.
// Require an actual round-trip, a live preload bridge, a rendered control and
// a renderer error that reaches the desktop log. The report lists the script
// files the main process has loaded by then, for the startup budget
// (scripts/check-startup-budget.mjs).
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
        const report = { kind: "desktop-ready", arch: process.arch, renderer: window.webContents.getOSProcessId(), host: owner?.pid, modules: loadedScripts() };
        // The caller quits next. Wait until the report, tens of kilobytes with the list, is written to the pipe.
        await new Promise<void>(resolve => { if (!process.send) resolve(); else process.send(report, () => resolve()); });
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

// A debugger that is switched on reports every script the process already
// holds before `post` returns. CommonJS and ES modules are both scripts.
function loadedScripts(): string[] {
  const urls: string[] = [];
  const session = new Session();
  session.connect();
  session.on("Debugger.scriptParsed", ({ params }) => { if (params.url.startsWith("file:")) urls.push(params.url); });
  session.post("Debugger.enable");
  session.post("Debugger.disable");
  session.disconnect();
  return urls;
}
