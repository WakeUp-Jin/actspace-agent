import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { attachWindowLifecycle, claimDesktopInstance, createStderrWriter, installProcessErrorLogging, runShutdownSteps } from "../main-lifecycle";

function fakeWindow() {
  return new EventEmitter();
}

describe("desktop diagnostics", () => {
  it("keeps one listener and stops mirroring logs when the launcher's pipe breaks", () => {
    const stream = new PassThrough();
    const mirror = createStderrWriter(stream);
    expect(stream.listenerCount("error")).toBe(0);
    mirror("starting\n");
    mirror("ready\n");
    expect(stream.listenerCount("error")).toBe(1);
    stream.emit("error", Object.assign(new Error("broken pipe"), { code: "EPIPE" }));
    mirror("closing\n");
    expect(stream.read().toString()).toBe("starting\nready\n");
  });

  it("does not raise an uncaught exception when a write fails asynchronously", async () => {
    const stream = new Writable({ write(_line, _encoding, done) {
      queueMicrotask(() => done(Object.assign(new Error("broken pipe"), { code: "EPIPE" })));
    } });
    const closed = new Promise<void>((resolve) => stream.once("close", resolve));
    const mirror = createStderrWriter(stream);
    mirror("starting\n");
    await closed;
    expect(() => mirror("ready\n")).not.toThrow();
  });

  it("does not retry a synchronous stderr failure", () => {
    const stream = new PassThrough();
    const write = vi.spyOn(stream, "write").mockImplementation(() => { throw new Error("stream closed"); });
    const mirror = createStderrWriter(stream);
    mirror("starting\n");
    mirror("ready\n");
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe("main window lifecycle", () => {
  it("leaves macOS activation to the system", () => {
    const app = Object.assign(new EventEmitter(), { requestSingleInstanceLock: vi.fn(() => false) });
    expect(claimDesktopInstance(app, () => undefined, "darwin")).toBe(true);
    expect(app.requestSingleInstanceLock).not.toHaveBeenCalled();
    expect(app.listenerCount("second-instance")).toBe(0);
  });

  it.each(["win32", "linux"] as const)("does not claim an occupied profile on %s", platform => {
    const app = Object.assign(new EventEmitter(), { requestSingleInstanceLock: () => false });
    expect(claimDesktopInstance(app, () => undefined, platform)).toBe(false);
    expect(app.listenerCount("second-instance")).toBe(0);
  });

  it.each(["win32", "linux"] as const)("restores and focuses the existing window on %s", platform => {
    const app = Object.assign(new EventEmitter(), { requestSingleInstanceLock: () => true });
    const calls: string[] = [];
    const win = {
      isMinimized: () => true,
      restore: () => { calls.push("restore"); },
      show: () => { calls.push("show"); },
      focus: () => { calls.push("focus"); },
    };
    let current: typeof win | undefined;
    expect(claimDesktopInstance(app, () => current, platform)).toBe(true);
    app.emit("second-instance"); // Initial startup, no window yet.
    current = win;
    app.emit("second-instance");
    win.isMinimized = () => false;
    app.emit("second-instance");
    current = undefined;
    app.emit("second-instance"); // Already shutting down.
    expect(calls).toEqual(["restore", "show", "focus", "show", "focus"]);
  });

  it("runs onClosed when the window closes", () => {
    const win = fakeWindow();
    const onClosed = vi.fn();
    attachWindowLifecycle(win, { onClosed });
    win.emit("closed");
    expect(onClosed).toHaveBeenCalledTimes(1);
  });
});

describe("shutdown steps", () => {
  it("keeps running later steps when one throws, and logs the failure", async () => {
    const log = vi.fn();
    const order: string[] = [];
    await runShutdownSteps([
      ["first", () => { order.push("first"); }],
      ["destroyed window", () => { throw new TypeError("Object has been destroyed"); }],
      ["async reject", async () => { throw new Error("rejected"); }],
      ["last", async () => { order.push("last"); }],
    ], log);
    expect(order).toEqual(["first", "last"]);
    expect(log).toHaveBeenCalledWith("shutdown step failed", expect.objectContaining({ step: "destroyed window", error: "Object has been destroyed" }));
    expect(log).toHaveBeenCalledWith("shutdown step failed", expect.objectContaining({ step: "async reject", error: "rejected" }));
  });
});

describe("main process error logging", () => {
  it("logs unhandled rejections and uncaught exceptions until disposed", () => {
    const target = new EventEmitter();
    const log = vi.fn();
    const dispose = installProcessErrorLogging(log, target);

    target.emit("unhandledRejection", new Error("lost promise"));
    target.emit("uncaughtExceptionMonitor", new Error("boom"), "uncaughtException");

    expect(log).toHaveBeenCalledWith("main process unhandled rejection", expect.objectContaining({ error: "lost promise" }));
    expect(log).toHaveBeenCalledWith("main process uncaught exception", expect.objectContaining({ error: "boom", origin: "uncaughtException" }));

    dispose();
    target.emit("unhandledRejection", "ignored");
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("registers on the real process and cleans up", () => {
    const before = process.listenerCount("unhandledRejection");
    const log = vi.fn();
    const dispose = installProcessErrorLogging(log);
    expect(process.listenerCount("unhandledRejection")).toBe(before + 1);
    process.emit("unhandledRejection", "plain reason", Promise.resolve());
    expect(log).toHaveBeenCalledWith("main process unhandled rejection", { error: "plain reason" });
    dispose();
    expect(process.listenerCount("unhandledRejection")).toBe(before);
  });
});
