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

it("preserves read-only captures and rejects malformed visibility flags", async () => {
  const helper = new Helper();
  const { target } = await helper.select(provider, "background");
  const first = target.capture({ signal, waitForForegroundMs: 0 });
  helper.reply({ id: 2, ...frame, occluded: true });
  expect(await first).toMatchObject({ occluded: true, bytes: image.bytes });
  const malformed = target.capture({ signal, waitForForegroundMs: 0 });
  helper.reply({ id: 3, ...frame, occluded: "true" });
  await expect(malformed).rejects.toMatchObject({ code: "capture_failed" });
  await target.close();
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

const applicationId = "a".repeat(64);
const windowId = "b".repeat(128);
const bound = { applicationId, windowId };
const bindOptions = { signal, mode: "background" as const, onEvent: vi.fn(), target: bound };

it("checks and explicitly requests just one permission on separate short-lived connections", async () => {
  const owner = new Helper();
  const { target } = await owner.select();
  for (const request of [undefined, "screenRecording", "accessibility"] as const) {
    const helper = new Helper();
    const reading = provider.permissions!(request);
    expect(helper.requests).toEqual([{ id: 1, op: "permissions", ...(request ? { request } : {}) }]);
    helper.reply({ id: 1, accessibility: true, screenRecording: false, private: "ignored" });
    await expect(reading).resolves.toEqual({ accessibility: true, screenRecording: false });
    expect(helper.stdin.writableEnded).toBe(true);
  }
  expect(owner.stdin.writableEnded).toBe(false);
  await target.close();
});

it("shares one guide across repeated requests while passive checks stay independent", async () => {
  const guide = new Helper();
  const first = provider.permissions!("screenRecording");
  const repeated = provider.permissions!("screenRecording");
  await expect(provider.permissions!("accessibility")).rejects.toMatchObject({ code: "busy" });
  expect(runtime.spawn).toHaveBeenCalledTimes(1);
  expect(guide.requests).toEqual([{ id: 1, op: "permissions", request: "screenRecording" }]);
  const other = new Helper();
  const check = provider.permissions!();
  expect(other.requests).toEqual([{ id: 1, op: "permissions" }]);
  other.reply({ id: 1, accessibility: false, screenRecording: false });
  await expect(check).resolves.toMatchObject({ screenRecording: false });
  guide.reply({ id: 1, accessibility: false, screenRecording: true });
  await expect(first).resolves.toEqual({ accessibility: false, screenRecording: true });
  await expect(repeated).resolves.toEqual({ accessibility: false, screenRecording: true });
  const next = new Helper();
  const result = provider.permissions!("accessibility");
  expect(next.requests[0]).toMatchObject({ request: "accessibility" });
  next.reply({ id: 1, accessibility: true, screenRecording: true });
  await expect(result).resolves.toMatchObject({ accessibility: true });
});

it("a fresh grant closes the stale helper without another request or a cached grant", async () => {
  const guide = new Helper();
  const pending = provider.permissions!("screenRecording");
  const fresh = new Helper();
  const focus = provider.permissions!();
  fresh.reply({ id: 1, accessibility: false, screenRecording: true });
  const expected = { accessibility: false, screenRecording: true };
  await expect(focus).resolves.toEqual(expected);
  await expect(pending).resolves.toEqual(expected);
  expect(guide.stdin.writableEnded).toBe(true);
  expect(guide.requests).toHaveLength(1);
  const revoked = new Helper();
  const reading = provider.permissions!();
  revoked.reply({ id: 1, accessibility: false, screenRecording: false });
  await expect(reading).resolves.toMatchObject({ screenRecording: false });
});

it("a late focus response cannot dismiss another guide after an error", async () => {
  const guide = new Helper();
  const failed = provider.permissions!("accessibility");
  const old = new Helper();
  const delayed = provider.permissions!();
  guide.reply({ id: 1, error: "disconnected" });
  await expect(failed).rejects.toMatchObject({ code: "disconnected" });
  const replacement = new Helper();
  const next = provider.permissions!("accessibility");
  old.reply({ id: 1, accessibility: true, screenRecording: false });
  await delayed;
  expect(replacement.stdin.writableEnded).toBe(false);
  replacement.reply({ id: 1, accessibility: false, screenRecording: false });
  await expect(next).resolves.toMatchObject({ accessibility: false });
});

it("fails closed on invalid permission input or a partial preflight reply", async () => {
  await expect(provider.permissions!("all" as never)).rejects.toMatchObject({ code: "invalid_action" });
  expect(runtime.spawn).not.toHaveBeenCalled();
  const helper = new Helper();
  const reading = provider.permissions!();
  helper.reply({ id: 1, accessibility: true, screenRecording: "false" });
  await expect(reading).rejects.toMatchObject({ code: "disconnected" });
  expect(helper.stdin.writableEnded).toBe(true);
});

it("resolves one app with bounded local labels, stripping unrelated private fields", async () => {
  const helper = new Helper();
  const read = provider.resolveApplication!("夹具", signal);
  expect(helper.requests).toEqual([{ id: 1, op: "resolve", application: "夹具" }]);
  helper.reply({ id: 1, application: {
    id: applicationId, name: "夹具", pid: 22,
    windows: [{ id: windowId, title: "A", private: "ignored" }, { id: "c".repeat(128), title: "" }],
  } });
  await expect(read).resolves.toEqual({
    id: applicationId, name: "夹具", windows: [{ id: windowId, title: "A" }, { id: "c".repeat(128), title: "" }],
  });
  expect(helper.stdin.writableEnded).toBe(true);
});

it("cancels resolution and never starts a picker on failed or unsupported resolution", async () => {
  const cancel = new AbortController();
  const first = new Helper();
  const read = provider.resolveApplication!("org.example.App", cancel.signal);
  cancel.abort();
  await expect(read).rejects.toMatchObject({ code: "cancelled" });
  await expect(provider.resolveApplication!("A", cancel.signal)).rejects.toMatchObject({ code: "cancelled" });
  for (const name of ["", "   ", "one\ntwo", "a".repeat(129)]) {
    await expect(provider.resolveApplication!(name, signal)).rejects.toMatchObject({ code: "invalid_action" });
  }
  expect(runtime.spawn).toHaveBeenCalledTimes(1);
  expect(first.stdin.writableEnded).toBe(true);
  for (const code of ["unsupported", "target_lost", "screen_denied", "input_denied"]) {
    const helper = new Helper();
    const resolve = provider.resolveApplication!("App", signal);
    helper.reply({ id: 1, code, delivery: "not_sent" });
    await expect(resolve).rejects.toMatchObject({ code });
    expect(helper.stdin.writableEnded).toBe(true);
    expect(helper.requests.map(r => r.op)).toEqual(["resolve"]);
  }
});

it("rejects unbounded, duplicate, malformed or unsafe application and window identities", async () => {
  const window = { id: windowId, title: "A" };
  for (const invalid of [
    { id: "../other" }, { name: "one\u202etwo" }, { name: "A".repeat(129) }, { windows: [] }, { windows: [window, window] },
    { windows: [{ id: windowId, title: "A".repeat(257) }] }, { windows: [{ id: "?", title: "A" }] },
    { windows: Array.from({ length: 33 }, (_, n) => ({ id: n.toString(16).padStart(128, "0"), title: "" })) },
  ]) {
    const helper = new Helper();
    const resolve = provider.resolveApplication!("App", signal);
    helper.reply({ id: 1, application: { id: applicationId, name: "App", windows: [window], ...invalid } });
    await expect(resolve).rejects.toMatchObject({ code: "disconnected" });
    expect(helper.stdin.writableEnded).toBe(true);
  }
});

it("directly binds only the exact acknowledged window in background mode", async () => {
  const helper = new Helper();
  const read = provider.select(bindOptions);
  expect(helper.requests).toEqual([{ op: "bind", id: 1, mode: "background", visualCursor: true, target: bound }]);
  helper.reply({ id: 1, title: "App", mode: "background", identity: frame.identity, target: bound });
  const target = await read;
  expect(target.mode).toBe("background");
  await target.close();
  expect(helper.stdin.writableEnded).toBe(true);
});

it("never opens a picker or uses foreground when a direct bind fails", async () => {
  await expect(provider.select({ ...bindOptions, mode: "foreground" })).rejects.toMatchObject({ code: "invalid_action" });
  await expect(provider.select({ ...bindOptions, target: { applicationId, windowId: "" } })).rejects.toMatchObject({ code: "invalid_action" });
  expect(runtime.spawn).not.toHaveBeenCalled();
  for (const target of [undefined, { applicationId, windowId: "c".repeat(128) }, { applicationId: "c".repeat(64), windowId }]) {
    const helper = new Helper();
    const read = provider.select(bindOptions);
    helper.reply({ id: 1, title: "App", mode: "background", identity: frame.identity, target });
    await expect(read).rejects.toMatchObject({ code: "target_lost" });
    expect(helper.stdin.writableEnded).toBe(true);
    expect(helper.requests.map(request => request.op)).toEqual(["bind"]);
  }
});

it("distinguishes an installed target with no window and a running app that must restart", async () => {
  const helper = new Helper();
  const pending = provider.resolveApplication!("Mole", signal);
  const application = { id: applicationId, name: "Mole", windows: [], needsOpen: true };
  helper.reply({ id: 1, application });
  await expect(pending).resolves.toEqual(application);
  const chrome = new Helper();
  const read = provider.resolveApplication!("Chrome", signal);
  chrome.reply({ id: 1, code: "application_changed", delivery: "not_sent" });
  await expect(read).rejects.toMatchObject({ code: "application_changed" });
});

it("binds open replies to the approved identity and requires real windows", async () => {
  for (const result of ["changed", "empty", "ok"]) {
    const helper = new Helper();
    const pending = provider.openApplication!("Mole", applicationId, signal);
    expect(helper.requests).toEqual([{ id: 1, op: "open", application: "Mole", applicationId }]);
    const app = { id: result === "changed" ? "9".repeat(64) : applicationId, name: "Mole",
      ...(result === "empty" ? { needsOpen: true, windows: [] } : { windows: [{ id: windowId, title: "Mole" }] }) };
    helper.reply({ id: 1, application: app });
    if (result === "ok") await expect(pending).resolves.toEqual(app);
    else await expect(pending).rejects.toMatchObject({ code: "target_lost" });
  }
});

it("sends short captions only with an existing window observation, never as input", async () => {
  const helper = new Helper();
  const { target } = await helper.select(provider, "background");
  const next = { signal, waitForForegroundMs: 0, expected: geometry };
  for (const caption of ["", "x\ny", "x".repeat(81), "\u202Emenu"]) {
    await expect(target.capture({ ...next, caption })).rejects.toMatchObject({ code: "invalid_action" });
  }
  const pending = target.capture({ ...next, caption: "已开始播放" });
  expect(helper.requests[1]).toEqual({ id: 2, op: "capture", waitForForegroundMs: 0, expected: geometry, caption: "已开始播放" });
  helper.reply({ id: 2, ...frame });
  await pending;
  await target.close();
});

it("accepts only the bounded native visual feedback states", async () => {
  const helper = new Helper();
  const { target } = await helper.select(provider, "background");
  for (const [index, visual] of ["unchanged", "settled", "changing", "private window"].entries()) {
    const result = target.capture({ expected: geometry, signal, waitForForegroundMs: 0 });
    helper.reply({ id: index + 2, ...frame, visual });
    if (index === 3) await expect(result).rejects.toMatchObject({ code: "capture_failed" });
    else expect(await result).toMatchObject({ visual });
  }
  await target.close();
});

it("does not trigger approval on an older interactive control bar", async () => {
  const helper = new Helper();
  const selected = provider.select({ mode: "background", signal, onEvent: vi.fn() });
  helper.reply({ id: 1, title: "Test", identity: "grant-a", mode: "background", interactive: true });
  const target = await selected;
  expect(target.present).toBeDefined();
  expect(target.feedback).toBeUndefined();
  expect(target.prepareDirect).toBeUndefined();
  await target.close();
});

it("negotiates control-bar commands, keeps visual-only operations separate and consumes one direct decision", async () => {
  const helper = new Helper();
  const onEvent = vi.fn(), onResume = vi.fn();
  const selected = provider.select({ mode: "background", signal, onEvent, onResume });
  helper.reply({ id: 1, title: "Test", identity: "grant-a", mode: "background", interactive: true, sessionApproval: true });
  const window = await selected;
  const point = { x: 1, y: 1 };
  const display = window.present!({ kind: "guide", expected: geometry, point, signal });
  expect(helper.requests.at(-1)).toMatchObject({ op: "present", action: { action: "guide", ...point } });
  helper.reply({ id: 2, delivery: "not_sent" });
  await display;
  helper.reply({ event: "target_in_use" });
  helper.reply({ resume: true });
  expect(onEvent).toHaveBeenCalledWith("target_in_use");
  expect(onResume).toHaveBeenCalledOnce();
  window.suspend!("target_in_use");
  expect(helper.requests.at(-1)).toEqual({ op: "hold", id: 0 });
  window.suspend!("geometry_changed");
  expect(helper.requests.at(-1)).toEqual({ op: "hideCursor", id: 0 });
  window.resume!();
  expect(helper.requests.at(-1)).toEqual({ op: "resume", id: 0 });
  const prepare = window.prepareDirect!({ ...send, action: { action: "click", ...point } });
  expect(helper.requests.at(-1)).toMatchObject({ op: "prepareDirect", action: { action: "click", ...point } });
  helper.reply({ id: 3, delivery: "not_sent", ticket: "single", canGuide: true });
  const pending = await prepare;
  const guided = pending.commit("guide");
  expect(helper.requests.at(-1)).toMatchObject({ op: "direct", ticket: "single", choice: "guide" });
  helper.reply({ id: 4, delivery: "not_sent", guided: true });
  await guided;
  await expect(pending.commit("direct-once")).rejects.toMatchObject({ code: "forbidden" });
  await window.close();
  const old = await new Helper().select(provider, "background");
  expect(old.target.prepareDirect).toBeUndefined();
  expect(old.target.present).toBeUndefined();
  await old.target.close();
});

it("parks the actual helper protocol until local resume, then captures without replaying an uncertain click", async () => {
  const helper = new Helper();
  const controller = new ComputerUseController({ provider, authorize: () => undefined, verifyArtifact: async () => false });
  const selected = controller.select("s");
  helper.reply({ id: 1, identity: frame.identity, title: "Test", mode: "background", interactive: true });
  await selected;
  const caller = { signal, sessionId: "s", agentRunId: "run", callId: "call" };
  const initial = controller.port.execute(caller, { action: "screenshot", activity: "search_music" });
  expect(helper.requests.at(-1)).toMatchObject({ op: "capture", activity: "search_music" });
  helper.reply({ id: 2, ...frame });
  const image = await initial;
  if (!image.ok) throw new Error(image.code);
  const pending = controller.port.execute(caller, { action: "click", frameId: image.frame.frameId, x: 15, y: 7 });
  helper.reply({ event: "target_in_use" });
  expect(helper.requests.slice(-2)).toEqual([{ op: "cancel", id: 3 }, { op: "hold", id: 0 }]);
  helper.reply({ id: 3, code: "paused", delivery: "unknown" });
  helper.reply({ resume: true });
  await vi.waitFor(() => expect(helper.requests.at(-1)).toEqual({ op: "capture", id: 4, waitForForegroundMs: 0 }));
  helper.reply({ id: 4, ...frame });
  expect(await pending).toMatchObject({ ok: true, delivery: "not_sent", interrupted: "unknown" });
  expect(helper.requests.map(r => r.op)).toEqual(["select", "capture", "send", "cancel", "hold", "resume", "capture"]);
  await controller.dispose();
});

it("separates initial presentation, independent input and verified session feedback", async () => {
  const helper = new Helper();
  const read = provider.select({ ...bindOptions, bringToFront: true, sessionFeedback: true });
  expect(helper.requests).toEqual([{ op: "bind", id: 1, mode: "background", visualCursor: true, target: bound,
    bringToFront: true, sessionFeedback: true }]);
  helper.reply({ id: 1, title: "App", mode: "background", identity: frame.identity, target: bound, interactive: true });
  const target = await read;
  const first = target.capture({ signal, waitForForegroundMs: 0 });
  helper.reply({ id: 2, ...frame, overlayHidden: true });
  expect(await first).toMatchObject({ overlayHidden: true });
  const malformed = target.capture({ signal, waitForForegroundMs: 0 });
  helper.reply({ id: 3, ...frame, overlayHidden: true, occluded: true });
  await expect(malformed).rejects.toMatchObject({ code: "capture_failed" });
  await target.close();
});

it("rejects a hidden presentation without an owning desktop and a foreground hint on a picker", async () => {
  await expect(provider.select({ signal, onEvent: vi.fn(), mode: "background", bringToFront: true }))
    .rejects.toMatchObject({ code: "invalid_action" });
  const helper = new Helper();
  const { target } = await helper.select(provider, "background");
  const first = target.capture({ signal, waitForForegroundMs: 0 });
  helper.reply({ id: 2, ...frame, overlayHidden: true });
  await expect(first).rejects.toMatchObject({ code: "capture_failed" });
  await target.close();
});

it("only uses the negotiated display channel and rejects any indication of input", async () => {
  const helper = new Helper();
  const selected = provider.select({ mode: "background", signal, onEvent: vi.fn() });
  helper.reply({ id: 1, title: "Lab", identity: "grant", mode: "background", interactive: true, overlayFeedback: true });
  const window = await selected;
  const feedback = { action: "say" as const, frameId: "fresh", text: "查看明细" };
  const display = window.feedback!({ expected: geometry, feedback, signal });
  expect(helper.requests.at(-1)).toMatchObject({ op: "feedback", expected: geometry, feedback });
  helper.reply({ id: 2, delivery: "not_sent" });
  await display;
  const failed = window.feedback!({ expected: geometry, feedback, signal });
  helper.reply({ id: 3, delivery: "sent" });
  await expect(failed).rejects.toMatchObject({ code: "disconnected" });
  await window.close();
});
