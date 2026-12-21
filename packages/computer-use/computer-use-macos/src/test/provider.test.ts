import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { ComputerUseController, ComputerUseProviderError, type ComputerUseMode } from "@actspace/computer-use";
import { fakeComputerUseImage } from "@actspace/computer-use/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Connection } from "../connection.js";
import { createMacOSComputerUseProvider } from "../index.js";

const runtime = vi.hoisted(() => ({
  spawn: vi.fn(),
  release: vi.fn(() => "24.2.0"),
  platform: vi.fn(() => "darwin"),
}));
vi.mock("node:child_process", () => ({ spawn: runtime.spawn }));
vi.mock("node:os", () => ({ release: runtime.release, platform: runtime.platform }));

const geometry = { x: -300, y: 25, width: 160, height: 100 };
const image = fakeComputerUseImage();
const frame = {
  identity: "grant-a",
  geometry,
  width: image.width,
  height: image.height,
  wholeWindow: true,
  png: Buffer.from(image.bytes).toString("base64"),
};
const provider = createMacOSComputerUseProvider({ helperPath: "/test/ActSpaceComputerUse" });

class Helper extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn(() => {
    this.emit("close");
  });
  requests: Record<string, any>[] = [];
  constructor(graceful = true) {
    super();
    this.stdin.on("data", (data) => this.requests.push(JSON.parse(data.toString())));
    if (graceful) this.stdin.on("finish", () => this.emit("close"));
    runtime.spawn.mockReturnValue(this);
  }
  reply(data: object) {
    this.stdout.write(`${JSON.stringify(data)}\n`);
  }
  async select(source = provider, mode: ComputerUseMode = "foreground") {
    const lifetime = new AbortController();
    const onEvent = vi.fn();
    const selection = source.select({ signal: lifetime.signal, onEvent, mode });
    const line = Buffer.from(`${JSON.stringify({ id: 1, title: "夹具\nA", identity: "grant-a", mode })}\n`);
    const split = line.indexOf("夹") + 1;
    this.stdout.write(line.subarray(0, split));
    this.stdout.write(line.subarray(split));
    const target = await selection;
    return { target, lifetime, onEvent };
  }
}

const signal = new AbortController().signal;
const capture = { signal, waitForForegroundMs: 15_000 };
const send = { expected: geometry, signal, action: { action: "click" as const, x: -299.75, y: 25.25 } };

beforeEach(() => {
  vi.clearAllMocks();
  runtime.platform.mockReturnValue("darwin");
  runtime.release.mockReturnValue("24.2.0");
});
afterEach(() => {
  vi.useRealTimers();
});

it("starts lazily with no credentials, retains UTF8 titles and handles split/coalesced lines", async () => {
  const helper = new Helper();
  expect(runtime.spawn).not.toHaveBeenCalled();
  const { target, onEvent } = await helper.select();
  expect(runtime.spawn).toHaveBeenCalledWith("/test/ActSpaceComputerUse", [], { env: {}, stdio: "pipe", cwd: "/" });
  expect(target.title).toBe("夹具 A");
  const pending = target.capture(capture);
  const line = `${JSON.stringify({ id: 2, ...frame })}\n`;
  helper.stdout.write(line.slice(0, -50));
  helper.stdout.write(`${line.slice(-50)}{"event":"occluded"}\n`);
  const screenshot = await pending;
  expect(screenshot).toMatchObject({ mediaType: "image/png", identity: "grant-a", geometry, wholeWindow: true });
  expect(screenshot.bytes).toEqual(image.bytes);
  expect(onEvent).toHaveBeenCalledWith("occluded");
  expect(helper.requests).toEqual([
    { op: "select", id: 1, visualCursor: true, mode: "foreground" },
    { op: "capture", id: 2, waitForForegroundMs: 15_000 },
  ]);
  await target.close();
  expect(onEvent).toHaveBeenCalledTimes(1);
});

it("samples the cursor preference once per selection and leaves observation and input unchanged", async () => {
  let visible = false;
  const visualCursor = vi.fn(() => visible);
  const source = createMacOSComputerUseProvider({ helperPath: "/test/ActSpaceComputerUse", visualCursor });
  expect(visualCursor).not.toHaveBeenCalled();
  const first = new Helper();
  const { target } = await first.select(source);
  visible = true;
  const observed = target.capture(capture);
  first.reply({ id: 2, ...frame });
  expect((await observed).bytes).toEqual(image.bytes);
  const sent = target.send(send);
  first.reply({ id: 3, delivery: "sent" });
  await sent;
  await target.close();
  expect(first.requests).toEqual([
    { op: "select", id: 1, visualCursor: false, mode: "foreground" },
    { op: "capture", id: 2, waitForForegroundMs: 15_000 },
    { op: "send", id: 3, expected: geometry, action: send.action },
  ]);
  const next = new Helper();
  await (await next.select(source, "background")).target.close();
  expect(next.requests).toEqual([{ op: "select", id: 1, visualCursor: true, mode: "background" }]);
  expect(visualCursor).toHaveBeenCalledTimes(2);
});

it.each([
  ["background", undefined, "background_unavailable"],
  ["background", "foreground", "background_unavailable"],
  ["background", "auto", "background_unavailable"],
  ["foreground", undefined, "disconnected"],
  ["foreground", "background", "disconnected"],
] as const)("closes before capture if %s selection receives %s", async (mode, reply, reason) => {
  const helper = new Helper();
  const controller = new ComputerUseController({ provider, authorize: () => undefined, verifyArtifact: async () => false });
  const selected = controller.select("s", mode);
  const caller = { signal, sessionId: "s", agentRunId: "run", callId: "call" };
  expect(await controller.port.execute(caller, { action: "screenshot" })).toMatchObject({ code: "not_selected" });
  helper.reply({ id: 1, identity: frame.identity, title: "A", mode: reply });
  expect(await selected).toEqual({ status: "idle", reason });
  expect(await controller.port.execute(caller, { action: "screenshot" })).toMatchObject({ code: "not_selected" });
  expect(helper.stdin.writableEnded).toBe(true);
  expect(helper.requests).toEqual([{ op: "select", id: 1, visualCursor: true, mode }]);
  expect(runtime.spawn).toHaveBeenCalledTimes(1);
});

it("rejects an invalid provider mode before spawn and foreground waits on a background target", async () => {
  for (const mode of [undefined, "auto", null]) {
    await expect(provider.select({ signal, onEvent: vi.fn(), mode: mode as ComputerUseMode })).rejects.toMatchObject({ code: "invalid_action" });
  }
  expect(runtime.spawn).not.toHaveBeenCalled();
  const helper = new Helper();
  const { target } = await helper.select(provider, "background");
  await expect(target.capture(capture)).rejects.toMatchObject({ code: "invalid_action", delivery: "not_sent" });
  expect(helper.requests).toHaveLength(1);
  await target.close();
});

it.each(["target_in_use", "background_unavailable"] as const)("preserves the background grant on %s during input and capture", async reason => {
  const helper = new Helper();
  const controller = new ComputerUseController({ provider, authorize: () => undefined, verifyArtifact: async () => false });
  const selected = controller.select("s");
  helper.reply({ id: 1, identity: frame.identity, title: "A", mode: "background" });
  expect(await selected).toMatchObject({ status: "waiting", mode: "background" });
  const caller = { signal, sessionId: "s", agentRunId: "run", callId: "call" };
  const observe = () => controller.port.execute(caller, { action: "screenshot" });
  const initial = observe();
  helper.reply({ id: 2, ...frame });
  const result = await initial;
  if (!result.ok) throw new Error(result.code);
  const input = { action: "click" as const, frameId: result.frame.frameId, x: 3, y: 5 };
  const pending = controller.port.execute(caller, input);
  helper.reply({ event: reason });
  expect(helper.requests.slice(-2)).toEqual([{ op: "cancel", id: 3 }, { op: "hideCursor", id: 0 }]);
  helper.reply({ id: 3, code: "paused", delivery: "unknown" });
  expect(await pending).toMatchObject({ code: reason, delivery: "unknown", retryable: false });
  expect(controller.getState("s")).toMatchObject({ status: "paused", mode: "background", reason });
  expect(controller.resume("s")).toMatchObject({ status: "waiting", mode: "background" });
  expect(await controller.port.execute(caller, input)).toMatchObject({ code: "stale_frame" });
  const refused = observe();
  helper.reply({ id: 4, code: reason, delivery: "not_sent" });
  expect(await refused).toMatchObject({ code: reason, delivery: "not_sent", retryable: false });
  expect(controller.getState("s")).toMatchObject({ status: "paused", mode: "background", reason });
  controller.resume("s");
  const resumed = observe();
  helper.reply({ id: 5, ...frame });
  expect(await resumed).toMatchObject({ ok: true });
  expect(helper.requests.filter(r => r.op === "capture")).toEqual([2, 4, 5].map(id => ({ id, op: "capture", waitForForegroundMs: 0 })));
  expect(helper.requests.filter(r => r.op === "send")).toHaveLength(1);
  expect(runtime.spawn).toHaveBeenCalledTimes(1);
  await controller.dispose();
  expect(helper.stdin.writableEnded).toBe(true);
});

it("hides on idle pause and cancels an in-flight drag independently, without waiting for a hide reply", async () => {
  const helper = new Helper();
  const controller = new ComputerUseController({ provider, authorize: () => undefined, verifyArtifact: async () => false });
  const selected = controller.select("s", "foreground");
  helper.reply({ id: 1, identity: frame.identity, title: "A", mode: "foreground" });
  await selected;
  const caller = { signal, sessionId: "s", agentRunId: "run", callId: "call" };
  const observe = async (id: number) => {
    const pending = controller.port.execute(caller, { action: "screenshot" });
    helper.reply({ id, ...frame });
    const result = await pending;
    if (!result.ok) throw new Error(result.code);
    return result.frame.frameId;
  };
  await observe(2);
  controller.pause("other");
  expect(helper.requests).toHaveLength(2);
  const hide = { op: "hideCursor", id: 0 };
  expect(controller.pause("s")).toMatchObject({ status: "paused" });
  controller.pause("s");
  expect(helper.requests.at(-1)).toEqual(hide);
  controller.resume("s");
  const frameId = await observe(3);
  const drag = controller.port.execute(caller, {
    action: "drag", frameId, from: { x: 0, y: 0 }, to: { x: 10, y: 10 },
  });
  controller.pause("s");
  expect(helper.requests.slice(-2)).toEqual([{ op: "cancel", id: 4 }, hide]);
  helper.reply({ id: 4, code: "paused", delivery: "unknown" });
  await expect(drag).resolves.toMatchObject({ code: "paused", delivery: "unknown" });
  controller.resume("s");
  await observe(5);
  helper.reply({ event: "focus_lost" });
  expect(helper.requests.at(-1)).toEqual(hide);
  await controller.stop("s");
  expect(helper.stdin.writableEnded).toBe(true);
  expect(helper.requests.filter(r => r.op === "hideCursor")).toHaveLength(3);
});

it.each([
  ["darwin", "24.1.0"],
  ["darwin", "23.6.0"],
  ["linux", "26.0.0"],
])("rejects unsupported system %s %s before spawn", async (platform, release) => {
  runtime.release.mockReturnValue(release);
  runtime.platform.mockReturnValue(platform);
  await expect(provider.select({ signal, onEvent: vi.fn(), mode: "background" })).rejects.toMatchObject({ code: "unsupported" });
  expect(runtime.spawn).not.toHaveBeenCalled();
});

it("never starts an aborted selection or searches PATH", async () => {
  await expect(provider.select({ signal: AbortSignal.abort(), onEvent: vi.fn(), mode: "background" })).rejects.toMatchObject({
    code: "cancelled",
  });
  const relative = createMacOSComputerUseProvider({ helperPath: "unsafe" });
  await expect(relative.select({ signal, onEvent: vi.fn(), mode: "background" })).rejects.toMatchObject({ code: "disconnected" });
  expect(runtime.spawn).not.toHaveBeenCalled();
});

it.each(["busy", "screen_denied", "input_denied", "cancelled", "background_unavailable", "target_in_use"])(
  "reports %s and closes before any input",
  async (code) => {
    const helper = new Helper();
    const selection = provider.select({ signal, onEvent: vi.fn(), mode: "background" });
    helper.reply({ id: 1, code, delivery: "not_sent" });
    await expect(selection).rejects.toMatchObject({ code, delivery: "not_sent" });
    expect(helper.stdin.writableEnded).toBe(true);
    expect(helper.requests).toHaveLength(1);
  },
);

it.each([
  ["screen_denied", "not_sent", "screen_denied", "not_sent"],
  ["unrecognized", "not_sent", "disconnected", undefined],
  ["screen_denied", "invalid", "disconnected", undefined],
])("sanitizes picker errors from another provider copy (%s, %s)", async (code, delivery, safeCode, safeDelivery) => {
  const helper = new Helper();
  const foreign = Object.assign(new Error("private detail"), { code, delivery });
  const request = vi.spyOn(Connection.prototype, "request").mockRejectedValueOnce(foreign);
  try {
    await expect(provider.select({ signal, onEvent: vi.fn(), mode: "background" })).rejects.toMatchObject({
      code: safeCode,
      delivery: safeDelivery,
      message: safeCode,
    });
    expect(helper.stdin.writableEnded).toBe(true);
  } finally {
    request.mockRestore();
  }
});

it("releases a pending picker when the lifetime ends", async () => {
  const helper = new Helper();
  const lifetime = new AbortController();
  const selection = provider.select({ signal: lifetime.signal, onEvent: vi.fn(), mode: "background" });
  lifetime.abort();
  await expect(selection).rejects.toMatchObject({ code: "cancelled", delivery: "not_sent" });
  expect(helper.stdin.writableEnded).toBe(true);
});

it("refuses crossed identities, malformed dimensions and missing PNGs", async () => {
  const helper = new Helper();
  const { target } = await helper.select();
  const a = target.capture(capture);
  helper.reply({ ...frame, id: 2, identity: "grant-b" });
  await expect(a).rejects.toMatchObject({ code: "target_lost" });
  const b = target.capture(capture);
  helper.reply({ ...frame, id: 3, height: 100000 });
  await expect(b).rejects.toMatchObject({ code: "invalid_geometry" });
  const c = target.capture(capture);
  helper.reply({ ...frame, id: 4, png: "" });
  await expect(c).rejects.toMatchObject({ code: "capture_failed" });
  const d = target.capture(capture);
  helper.reply({ ...frame, id: 5, wholeWindow: false });
  await expect(d).rejects.toMatchObject({ code: "invalid_geometry" });
  await target.close();
});

it("honors pause when a late successful send races with cancellation", async () => {
  const helper = new Helper();
  const { target } = await helper.select();
  const abort = new AbortController();
  const pending = target.send({ ...send, signal: abort.signal });
  abort.abort("paused");
  helper.reply({ id: 2, delivery: "sent" });
  await expect(pending).rejects.toMatchObject({ code: "paused", delivery: "sent" });
  await target.close();
});

it("revokes on non-pause cancellation even if a stale reply arrives", async () => {
  const helper = new Helper();
  const { target } = await helper.select();
  const abort = new AbortController();
  const pending = target.capture({ ...capture, signal: abort.signal });
  abort.abort();
  helper.reply({ ...frame, id: 2 });
  await expect(pending).rejects.toMatchObject({ code: "cancelled", delivery: "not_sent" });
  expect(helper.stdin.writableEnded).toBe(true);
  await target.close();
});

it("sends a cancellation independently, preserves the pause and lets the user resume", async () => {
  const helper = new Helper();
  const { target } = await helper.select();
  const abort = new AbortController();
  const pending = target.send({ ...send, signal: abort.signal });
  abort.abort("paused");
  expect(helper.requests.at(-1)).toEqual({ op: "cancel", id: 2 });
  await expect(target.send(send)).rejects.toMatchObject({ code: "busy", delivery: "not_sent" });
  helper.reply({ id: 2, code: "paused", delivery: "unknown" });
  await expect(pending).rejects.toMatchObject({ code: "paused", delivery: "unknown" });
  const resumed = target.capture(capture);
  helper.reply({ id: 3, ...frame });
  await expect(resumed).resolves.toMatchObject({ identity: frame.identity });
  await target.close();
});

it.each(["target_lost", "emergency_stop", "disconnected"])("ends the grant on %s without replay", async (event) => {
  const helper = new Helper();
  const { target, onEvent } = await helper.select();
  const pending = target.send(send);
  helper.reply({ event });
  await expect(pending).rejects.toMatchObject({ code: event, delivery: "unknown" });
  await expect(target.send(send)).rejects.toMatchObject({ code: "cancelled", delivery: "not_sent" });
  expect(helper.requests.filter((request) => request.op === "send")).toHaveLength(1);
  await Promise.all([target.close(), target.close()]);
  expect(onEvent).toHaveBeenCalledExactlyOnceWith(event);
});

it("reports an ambiguous outcome on pipe failure without forwarding private data", async () => {
  const helper = new Helper();
  const { target, onEvent } = await helper.select();
  const pending = target.send({ ...send, action: { action: "type", text: "private" } });
  helper.stderr.write("private\n");
  helper.stdin.emit("error", new Error("/private/path with raw stderr"));
  await expect(pending).rejects.toEqual(new ComputerUseProviderError("disconnected", "unknown"));
  expect(onEvent).toHaveBeenCalledExactlyOnceWith("disconnected");
  await target.close();
});

it("closes on an unexpected exit while idle", async () => {
  const helper = new Helper();
  const { target, onEvent } = await helper.select();
  helper.emit("close", 1);
  expect(onEvent).toHaveBeenCalledExactlyOnceWith("disconnected");
  await expect(target.capture(capture)).rejects.toMatchObject({ code: "cancelled" });
});

it("bounds the time allowed for individually addressed background keys", async () => {
  vi.useFakeTimers();
  const helper = new Helper();
  const { target, onEvent } = await helper.select(provider, "background");
  const action = { action: "type" as const, text: "中".repeat(2000) };
  const pending = expect(target.send({ ...send, action })).rejects.toMatchObject({ code: "timeout", delivery: "unknown" });
  await vi.advanceTimersByTimeAsync(29_999);
  expect(onEvent).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(onEvent).toHaveBeenCalledExactlyOnceWith("timeout");
  await pending;
  await target.close();
});

it("terminates a stalled helper after the response timeout and release grace period", async () => {
  vi.useFakeTimers();
  const helper = new Helper(false);
  const { target, onEvent } = await helper.select();
  const pending = expect(target.send(send)).rejects.toMatchObject({ code: "timeout", delivery: "unknown" });
  await vi.advanceTimersByTimeAsync(10_001);
  expect(onEvent).toHaveBeenCalledExactlyOnceWith("timeout");
  expect(helper.stdin.writableEnded).toBe(true);
  expect(helper.kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1500);
  await pending;
  await target.close();
  expect(helper.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
});

it("bounds input and output sizes and discards unrecognized response codes", async () => {
  for (const data of ['{"id":2,"code":"private"}\n', '{"id":42}\n', "invalid\n", Buffer.alloc(8 * 1024 * 1024 + 1)]) {
    const helper = new Helper();
    const { target } = await helper.select();
    await expect(target.send({ ...send, action: { action: "type", text: "a".repeat(17_000) } })).rejects.toMatchObject({
      code: "invalid_action",
      delivery: "not_sent",
    });
    const pending = target.send(send);
    helper.stdout.write(data);
    await expect(pending).rejects.toMatchObject({ code: "disconnected", delivery: "unknown" });
    await target.close();
  }
});

it("maps pixels only once, consumes frames and distinguishes sent then failed observation", async () => {
  const helper = new Helper();
  const controller = new ComputerUseController({
    provider,
    authorize: () => undefined,
    verifyArtifact: async () => false,
  });
  const selected = controller.select("s");
  helper.reply({ id: 1, identity: frame.identity, title: "A", mode: "background" });
  await selected;
  const caller = { signal, sessionId: "s", agentRunId: "run", callId: "call" };
  const capture = controller.port.execute(caller, { action: "screenshot" });
  helper.reply({ id: 2, ...frame });
  const result = await capture;
  if (!result.ok) throw new Error(result.code);
  const click = { action: "click" as const, x: 0, y: 0, frameId: result.frame.frameId };
  const action = controller.port.execute(caller, click);
  expect(helper.requests.at(-1)).toEqual({ op: "send", id: 3, expected: geometry, action: send.action });
  helper.reply({ id: 3, delivery: "sent" });
  await vi.waitFor(() => expect(helper.requests.at(-1)?.op).toBe("capture"));
  helper.reply({ id: 4, code: "capture_failed", delivery: "not_sent" });
  await expect(action).resolves.toMatchObject({ code: "capture_failed", delivery: "sent", retryable: false });
  await expect(controller.port.execute(caller, click)).resolves.toMatchObject({ code: "stale_frame" });
  expect(helper.requests.filter((r) => r.op === "send")).toHaveLength(1);
  await controller.dispose();
});
