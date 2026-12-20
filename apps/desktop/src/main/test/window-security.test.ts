import { EventEmitter } from "node:events";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ shell: { openExternal: vi.fn() } }));

import { attachNavigationGuards, blockWebviewAttachment, buildContentSecurityPolicy, createAppUrlMatcher, createMainWindowOptions, installContentSecurityPolicy } from "../window-security";

function fakeWindow() {
  const contents = Object.assign(new EventEmitter(), {
    openHandler: undefined as undefined | ((details: { url: string }) => { action: "deny" }),
    setWindowOpenHandler(handler: (details: { url: string }) => { action: "deny" }) {
      this.openHandler = handler;
    },
  });
  return { webContents: contents };
}

function navigate(win: ReturnType<typeof fakeWindow>, url: string) {
  const event = { preventDefault: vi.fn() };
  win.webContents.emit("will-navigate", event, url);
  return event;
}

describe("main window options", () => {
  const input = { preload: "/app/preload.js", title: "ActSpace", backgroundColor: "#181916" };

  it.each(["win32", "linux"] as const)("keeps native caption buttons on %s", (platform) => {
    const options = createMainWindowOptions({ ...input, platform });
    expect(options.titleBarStyle).toBe("default");
    expect(options.trafficLightPosition).toBeUndefined();
    expect(options.autoHideMenuBar).toBe(true);
  });

  it("retains the inset traffic lights on macOS", () => {
    expect(createMainWindowOptions({ ...input, platform: "darwin" })).toMatchObject({
      titleBarStyle: "hidden", trafficLightPosition: { x: 16, y: 16 },
    });
  });

  it("fits the initial window and minimum height into a scaled work area", () => {
    expect(createMainWindowOptions({ ...input, platform: "win32", workArea: { width: 1093, height: 580 } }))
      .toMatchObject({ width: 1093, height: 580, minWidth: 480, minHeight: 580 });
  });

  it("paints the window in the given colour before the page draws", () => {
    expect(createMainWindowOptions(input).backgroundColor).toBe("#181916");
    expect(createMainWindowOptions({ ...input, backgroundColor: "#f7f7f5" }).backgroundColor).toBe("#f7f7f5");
  });

  it("keeps the renderer sandboxed and isolated", () => {
    const options = createMainWindowOptions(input);
    expect(options.webPreferences).toMatchObject({
      preload: "/app/preload.js",
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    });
    expect(options.title).toBe("ActSpace");
  });
});

describe("app URL matcher", () => {
  const indexHtmlPath = join("/Applications/ActSpace.app/Contents/Resources/app/dist", "index.html");

  it("accepts the dist index file with any query or hash", () => {
    const isAppUrl = createAppUrlMatcher({ indexHtmlPath });
    const href = pathToFileURL(indexHtmlPath).href;
    expect(isAppUrl(href)).toBe(true);
    expect(isAppUrl(`${href}?view=settings#models`)).toBe(true);
    expect(isAppUrl(pathToFileURL("/etc/passwd").href)).toBe(false);
    expect(isAppUrl(pathToFileURL(join(indexHtmlPath, "..", "other.html")).href)).toBe(false);
    expect(isAppUrl("https://example.com/")).toBe(false);
    expect(isAppUrl("not a url")).toBe(false);
  });

  it("accepts only the dev server origin in development", () => {
    const isAppUrl = createAppUrlMatcher({ devServerUrl: "http://127.0.0.1:5173", indexHtmlPath });
    expect(isAppUrl("http://127.0.0.1:5173/")).toBe(true);
    expect(isAppUrl("http://127.0.0.1:5173/src/main.tsx?x=1")).toBe(true);
    expect(isAppUrl("http://127.0.0.1:5174/")).toBe(false);
    expect(isAppUrl("http://localhost:5173/")).toBe(false);
    expect(isAppUrl(pathToFileURL(indexHtmlPath).href)).toBe(false);
  });
});

describe("navigation guards", () => {
  const isAppUrl = (url: string) => url.startsWith("file:///app/");

  it("denies every new window and hands the URL to the safe opener", async () => {
    const win = fakeWindow();
    const openExternal = vi.fn(async () => true);
    attachNavigationGuards(win, isAppUrl, openExternal);

    expect(win.webContents.openHandler!({ url: "https://example.com/docs" })).toEqual({ action: "deny" });
    expect(win.webContents.openHandler!({ url: "file:///app/index.html" })).toEqual({ action: "deny" });
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledTimes(2));
    expect(openExternal).toHaveBeenCalledWith("https://example.com/docs");
  });

  it("cancels top-level navigation away from the app", async () => {
    const win = fakeWindow();
    const openExternal = vi.fn(async () => true);
    attachNavigationGuards(win, isAppUrl, openExternal);

    expect(navigate(win, "https://example.com/").preventDefault).toHaveBeenCalledTimes(1);
    expect(navigate(win, "file:///etc/passwd").preventDefault).toHaveBeenCalledTimes(1);
    expect(navigate(win, "file:///app/index.html#settings").preventDefault).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledTimes(2));
    expect(openExternal).not.toHaveBeenCalledWith("file:///app/index.html#settings");
  });

  it("swallows opener failures", async () => {
    const win = fakeWindow();
    const openExternal = vi.fn(async () => { throw new Error("no handler"); });
    const onRejection = vi.fn();
    process.on("unhandledRejection", onRejection);
    try {
      attachNavigationGuards(win, isAppUrl, openExternal);
      win.webContents.openHandler!({ url: "https://example.com/" });
      await vi.waitFor(() => expect(openExternal).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(onRejection).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });

  it("uses openExternalSafely by default, so unsafe URLs are dropped", async () => {
    const { shell } = await import("electron");
    const win = fakeWindow();
    attachNavigationGuards(win, isAppUrl);
    win.webContents.openHandler!({ url: "javascript:alert(1)" });
    navigate(win, "file:///etc/passwd");
    win.webContents.openHandler!({ url: "https://example.com/ok" });
    await vi.waitFor(() => expect(shell.openExternal).toHaveBeenCalledWith("https://example.com/ok"));
    expect(shell.openExternal).toHaveBeenCalledTimes(1);
  });
});

describe("webview blocking", () => {
  it("prevents <webview> attachment on every new webContents", () => {
    const app = new EventEmitter();
    blockWebviewAttachment(app as never);
    const contents = new EventEmitter();
    app.emit("web-contents-created", {}, contents);
    const event = { preventDefault: vi.fn() };
    contents.emit("will-attach-webview", event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
  });
});

describe("content security policy", () => {
  function directives(policy: string): Record<string, string> {
    return Object.fromEntries(policy.split("; ").map((directive) => {
      const [name, ...values] = directive.split(" ");
      return [name, values.join(" ")];
    }));
  }

  it("locks scripts to the bundle and blocks frames, plugins, workers and form targets in production", () => {
    const policy = directives(buildContentSecurityPolicy());
    expect(policy).toMatchObject({
      "default-src": "'self'",
      "script-src": "'self'",
      "img-src": "'self' data: blob:",
      "connect-src": "'self'",
      "worker-src": "'none'",
      "object-src": "'none'",
      "frame-src": "'none'",
      "frame-ancestors": "'none'",
      "base-uri": "'none'",
      "form-action": "'none'",
    });
    expect(policy["script-src"]).not.toContain("unsafe");
    expect(buildContentSecurityPolicy()).not.toMatch(/unsafe-eval|http:|ws:/);
  });

  it("only relaxes inline scripts and the dev server connection when Vite serves the page", () => {
    const policy = directives(buildContentSecurityPolicy({ devServerUrl: "http://localhost:5173/" }));
    expect(policy["script-src"]).toBe("'self' 'unsafe-inline'");
    expect(policy["connect-src"]).toBe("'self' http://localhost:5173 ws://localhost:5173");
    expect(policy["frame-src"]).toBe("'none'");
    expect(directives(buildContentSecurityPolicy({ devServerUrl: "not a url" }))["script-src"]).toBe("'self'");
  });

  it("sets the header on document responses only and replaces any existing policy", () => {
    let listener: ((details: { resourceType: string; responseHeaders?: Record<string, string[]> }, callback: (response: { responseHeaders?: Record<string, string[]> }) => void) => void) | undefined;
    installContentSecurityPolicy({ webRequest: { onHeadersReceived: (fn) => { listener = fn; } } }, "default-src 'self'");
    const responses: Array<{ responseHeaders?: Record<string, string[]> }> = [];
    listener!({ resourceType: "mainFrame", responseHeaders: { "content-security-policy": ["default-src *"], "Content-Type": ["text/html"] } }, (response) => responses.push(response));
    listener!({ resourceType: "subFrame", responseHeaders: {} }, (response) => responses.push(response));
    listener!({ resourceType: "script", responseHeaders: { "Content-Type": ["text/javascript"] } }, (response) => responses.push(response));
    listener!({ resourceType: "mainFrame" }, (response) => responses.push(response));
    expect(responses).toEqual([
      { responseHeaders: { "Content-Type": ["text/html"], "Content-Security-Policy": ["default-src 'self'"] } },
      { responseHeaders: { "Content-Security-Policy": ["default-src 'self'"] } },
      { responseHeaders: { "Content-Type": ["text/javascript"] } },
      { responseHeaders: { "Content-Security-Policy": ["default-src 'self'"] } },
    ]);
  });
});
