import { expect, it, vi } from "vitest";
import {
  ComputerUseProviderError, type ComputerUseCaller, type ComputerUseLiveAction, type ComputerUseMode, type ComputerUseResult,
} from "../src/index.js";
import { createFakeComputerUse } from "../src/testing.js";

const session = "a";
const caller: ComputerUseCaller = { sessionId: session, agentRunId: "run", callId: "call", signal: new AbortController().signal };
const observe = { action: "screenshot" } as const;
const click = (frameId: string) => ({ action: "click", frameId, x: 2, y: 4 } as const);
function id(result: ComputerUseResult): string {
  if (!result.ok) throw new Error(result.code);
  return result.frame.frameId;
}
async function active(mode?: ComputerUseMode) {
  const fixture = createFakeComputerUse();
  const target = { mode: mode ?? "background", title: "Test window" };
  expect(await fixture.controller.select(session, mode)).toEqual({ status: "waiting", ...target });
  const frameId = id(await fixture.port.execute(caller, observe));
  expect(fixture.controller.getState(session)).toEqual({ status: "active", ...target });
  return { ...fixture, frameId };
}

it("defaults to background, operates while covered, and cannot change mode until a new selection", async () => {
  const { controller, provider, port } = createFakeComputerUse();
  const select = vi.spyOn(provider, "select");
  provider.foreground = false;
  provider.occluded = true;
  await controller.select(session);
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ mode: "background" }));
  const frameId = id(await port.execute(caller, observe));
  expect(await controller.select(session, "foreground")).toMatchObject({ status: "active", mode: "background" });
  expect(await port.execute(caller, click(frameId))).toMatchObject({ ok: true, delivery: "sent" });
  expect(controller.pause(session)).toMatchObject({ status: "paused", mode: "background" });
  expect(await controller.select(session, "foreground")).toMatchObject({ status: "paused", mode: "background" });
  expect(controller.resume(session)).toMatchObject({ status: "waiting", mode: "background" });
  id(await port.execute(caller, observe));
  expect(provider.captures).toEqual([0, 0, 0]);
  expect(select).toHaveBeenCalledTimes(1);
  await controller.stop(session);
  expect(await controller.select(session, "foreground")).toMatchObject({ status: "waiting", mode: "foreground" });
  expect(select).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "foreground" }));
  await controller.dispose();
});

it("keeps covered frames read-only until a fresh visible capture without a manual resume", async () => {
  const { controller, provider, port } = createFakeComputerUse();
  const visible = provider.image;
  const covered = { ...visible, occluded: true as const };
  provider.image = covered;
  await controller.select(session);
  const first = await port.execute(caller, observe);
  expect(first).toMatchObject({ ok: true, frame: { occluded: true } });
  const frameId = id(first);
  provider.image = visible;
  for (const action of [click(frameId), { action: "type", text: "x", frameId },
    { ...click(frameId), requestDirect: true }, { action: "guide", x: 2, y: 4, frameId }] as const) {
    expect(await port.execute(caller, action)).toMatchObject({ code: "feedback_unavailable", delivery: "not_sent" });
  }
  const next = id(await port.execute(caller, observe));
  expect(await port.execute(caller, click(frameId))).toMatchObject({ code: "stale_frame" });
  expect(provider.inputs).toHaveLength(0);
  expect(await port.execute(caller, click(next))).toMatchObject({ ok: true, delivery: "sent" });
  expect(provider.inputs).toHaveLength(1);
  expect(provider.selections).toBe(1);
  await controller.dispose();
});

it("does not pause, replay or lose delivery when feedback disappears during or after input", async () => {
  const { controller, provider, port, frameId } = await active();
  const covered = new ComputerUseProviderError("occluded", "not_sent");
  provider.beforeSend = vi.fn().mockRejectedValueOnce(covered);
  expect(await port.execute(caller, click(frameId))).toMatchObject({ code: "feedback_unavailable", delivery: "not_sent" });
  expect(controller.getState(session).status).toBe("active");
  const next = id(await port.execute(caller, observe));
  provider.beforeCapture = vi.fn().mockRejectedValueOnce(covered);
  expect(await port.execute(caller, click(next))).toMatchObject({ code: "feedback_unavailable", delivery: "sent" });
  const fresh = id(await port.execute(caller, observe));
  provider.emit("occluded");
  expect(await port.execute(caller, click(fresh))).toMatchObject({ code: "stale_frame" });
  id(await port.execute(caller, observe));
  expect(provider.inputs).toHaveLength(1);
  expect(controller.hasHandoff(session)).toBe(false);
  await controller.dispose();
});

it("refuses an invalid mode or a provider that did not confirm background isolation", async () => {
  const { controller, provider, port } = createFakeComputerUse();
  expect(await controller.select(session, "auto" as ComputerUseMode)).toMatchObject({ reason: "invalid_action" });
  expect(provider.selections).toBe(0);
  const open = provider.select.bind(provider);
  vi.spyOn(provider, "select").mockImplementationOnce(async input => ({ ...await open(input), mode: "foreground" }));
  expect(await controller.select(session)).toEqual({ status: "idle", reason: "background_unavailable" });
  expect(await port.execute(caller, observe)).toMatchObject({ code: "not_selected" });
  expect(provider.releases).toBe(1);
  expect(provider.captures).toHaveLength(0);
});

it.each(["target_in_use", "background_unavailable"] as const)("pauses on %s without fallback, invalidates input and requires a fresh observation", async reason => {
  const { provider, controller, port, frameId } = await active();
  provider.interacting = reason === "target_in_use";
  provider.backgroundAvailable = reason !== "background_unavailable";
  expect(await port.execute(caller, click(frameId))).toMatchObject({ code: reason, delivery: "not_sent", retryable: false });
  expect(controller.getState(session)).toEqual({ status: "paused", mode: "background", title: provider.title, reason });
  expect((await port.execute(caller, observe)).ok).toBe(false);
  provider.interacting = false;
  provider.backgroundAvailable = true;
  expect(controller.resume(session)).toMatchObject({ status: "waiting", mode: "background" });
  expect(await port.execute(caller, click(frameId))).toMatchObject({ code: "stale_frame" });
  id(await port.execute(caller, observe));
  expect(provider.captures).toEqual([0, 0]);
  expect(provider.inputs).toEqual([]);
  expect(provider.selections).toBe(1);
  await controller.dispose();
});

it("honors a background pause arriving with selection or during the first observation", async () => {
  const { provider, controller, port } = createFakeComputerUse();
  provider.beforeSelect = async () => provider.emit("target_in_use");
  expect(await controller.select(session)).toMatchObject({ status: "paused", reason: "target_in_use", mode: "background" });
  controller.resume(session);
  provider.beforeCapture = async () => provider.emit("background_unavailable");
  expect(await port.execute(caller, observe)).toMatchObject({ code: "background_unavailable", delivery: "not_sent" });
  expect(provider.captures).toHaveLength(0);
  expect(controller.getState(session)).toMatchObject({ status: "paused", mode: "background", reason: "background_unavailable" });
  await controller.dispose();
});

it("recognizes safe provider codes from an independent package copy and never exposes an arbitrary error", async () => {
  const { controller, provider } = createFakeComputerUse();
  class OtherProviderError extends Error {
    constructor(readonly code: string) { super(code); }
  }
  provider.beforeSelect = async () => { throw new OtherProviderError("screen_denied"); };
  await expect(controller.select(session)).resolves.toMatchObject({ reason: "screen_denied" });
  provider.beforeSelect = async () => { throw new OtherProviderError("untrusted marker"); };
  await expect(controller.select(session)).resolves.toMatchObject({ reason: "disconnected" });
});

it("serializes and consumes before dispatch, automatically returns a fresh image, hides target identity", async () => {
  const { provider, port, frameId } = await active();
  const first = port.execute(caller, click(frameId));
  expect(await port.execute(caller, click(frameId))).toMatchObject({ code: "busy", delivery: "not_sent" });
  const next = await first;
  expect(id(next)).not.toBe(frameId);
  expect(next).toMatchObject({ delivery: "sent", frame: { width: 320, height: 200 } });
  expect(Object.keys(next.ok && next.frame || {}).sort()).toEqual(["bytes", "capturedAt", "frameId", "height", "mediaType", "width"]);
  expect(await port.execute(caller, click(frameId))).toMatchObject({ code: "stale_frame" });
  expect(provider.inputs).toEqual([{ action: "click", x: -98.75, y: 27.25 }]);
  expect(provider.captures).toEqual([0, 0]);
});

it("rejects spoofed selectors, historical actions, out-of-bounds drags and missing or stale frames without delivery", async () => {
  const { port, provider, frameId } = await active();
  for (const action of [
    { ...click(frameId), x: NaN }, { ...click(frameId), windowId: 13 }, { ...click(frameId), x: 320 },
    { ...click(frameId), visualCursor: false }, { action: "screenshot", visualCursor: false }, { action: "hideCursor" },
    { ...click(frameId), mode: "foreground" }, { action: "screenshot", mode: "foreground" },
    { action: "key", key: "Enter" }, { action: "key", frameId, key: "Command+Q" }, { action: "type", text: "no id" },
    { action: "drag", frameId, from: { x: 0, y: 0 }, to: { x: 3, y: 200 } },
    { action: "recall_frame", frameId }, { action: "list_frames" },
  ]) expect(await port.execute(caller, action as ComputerUseLiveAction)).toMatchObject({ ok: false, delivery: "not_sent" });
  expect(id(await port.execute(caller, { action: "wait", ms: 1 }))).not.toBe(frameId);
  expect(await port.execute(caller, { action: "key", frameId, key: "Enter" })).toMatchObject({ code: "stale_frame" });
  expect(provider.inputs).toHaveLength(0);
});

it("denies a second session and a second Host, releases control and invalidates the old grant", async () => {
  const { provider, controller, port, frameId } = await active();
  const second = createFakeComputerUse({ provider });
  expect(await controller.select("b")).toEqual({ status: "busy", reason: "busy" });
  expect(await second.controller.select("b")).toMatchObject({ reason: "busy" });
  expect(await controller.stop("b")).toMatchObject({ status: "busy" });
  expect(await port.execute({ ...caller, sessionId: "b" }, click(frameId))).toMatchObject({ code: "not_selected" });
  await controller.stop(session);
  await second.controller.select("b");
  const b = { ...caller, sessionId: "b" };
  id(await second.port.execute(b, observe));
  expect(await second.port.execute(b, click(frameId))).toMatchObject({ code: "stale_frame" });
  expect(provider.inputs).toHaveLength(0);
  await second.controller.dispose();
  expect(provider.releases).toBe(2);
});

it.each(["focus_lost", "occluded", "geometry_changed"] as const)("pauses and invalidates on %s, resume requires observation", async reason => {
  const { provider, controller, port, frameId } = await active("foreground");
  if (reason === "focus_lost") provider.foreground = false;
  if (reason === "occluded") provider.occluded = true;
  if (reason === "geometry_changed") provider.geometry = { ...provider.geometry, x: 0 };
  expect(await port.execute(caller, { action: "type", frameId, text: "private" })).toMatchObject({ code: reason, delivery: "not_sent" });
  expect(controller.getState(session)).toMatchObject({ status: "paused", reason, mode: "foreground" });
  expect(await port.execute(caller, observe)).toMatchObject({ code: "paused" });
  provider.foreground = true;
  provider.occluded = false;
  expect(controller.resume(session)).toMatchObject({ status: "waiting", mode: "foreground" });
  expect(await port.execute(caller, click(frameId))).toMatchObject({ code: "stale_frame" });
  id(await port.execute(caller, observe));
  expect(provider.captures).toEqual([15000, 15000]);
  expect(provider.inputs).toHaveLength(0);
});

it("stops on identity replacement, even with the same title", async () => {
  const { provider, controller, port, frameId } = await active();
  provider.identity = "new-instance";
  expect(await port.execute(caller, click(frameId))).toMatchObject({ code: "target_lost", delivery: "not_sent" });
  expect(controller.getState(session)).toMatchObject({ status: "idle", reason: "target_lost" });
  expect(provider.releases).toBe(1);
  expect(provider.inputs).toHaveLength(0);
});

it("distinguishes a failed observation after a side effect from a retryable observation", async () => {
  const { provider, port, frameId } = await active();
  provider.beforeCapture = async () => { throw new Error("do not expose this"); };
  expect(await port.execute(caller, click(frameId))).toEqual({ ok: false, code: "capture_failed", delivery: "sent", retryable: false });
  expect(await port.execute(caller, click(frameId))).toMatchObject({ code: "stale_frame" });
  expect(await port.execute(caller, observe)).toMatchObject({ code: "capture_failed", delivery: "not_sent", retryable: true });
  expect(provider.inputs).toHaveLength(1);
});

it.each(["not_sent", "sent", "unknown"] as const)("reports %s on dispatch failure and never retries", async delivery => {
  const { provider, port, frameId } = await active();
  provider.beforeSend = async () => {
    if (delivery === "unknown") throw new Error("private data");
    throw new ComputerUseProviderError("input_failed", delivery);
  };
  expect(await port.execute(caller, click(frameId))).toEqual({
    ok: false, code: delivery === "unknown" ? "disconnected" : "input_failed", delivery, retryable: false,
  });
  expect((await port.execute(caller, click(frameId))).ok).toBe(false);
});

it.each(["pause", "focus_lost", "emergency_stop", "stop", "abort", "dispose"] as const)("interrupts a pending send via %s", async event => {
  const { provider, controller, port, frameId } = await active();
  const abort = new AbortController();
  provider.beforeSend = signal => new Promise(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  const pending = port.execute({ ...caller, signal: abort.signal }, click(frameId));
  if (event === "stop") await controller.stop(session);
  else if (event === "dispose") await controller.dispose();
  else if (event === "pause") controller.pause(session);
  else if (event === "abort") abort.abort();
  else provider.emit(event);
  expect(await pending).toMatchObject({ ok: false, delivery: "not_sent" });
  expect(provider.inputs).toHaveLength(0);
  const paused = event === "pause" || event === "focus_lost";
  expect(provider.releases).toBe(paused ? 0 : 1);
  expect(controller.getState(session).status).toBe(paused ? "paused" : "idle");
  expect((await port.execute(caller, click(frameId))).ok).toBe(false);
});

it("stops immediately during wait without another capture or new grant after unload", async () => {
  const { controller, port, provider } = await active();
  const pending = port.execute(caller, { action: "wait", ms: 5000 });
  await controller.dispose();
  expect(await pending).toMatchObject({ ok: false, code: "disconnected", delivery: "not_sent" });
  expect(provider.captures).toHaveLength(1);
  expect((await controller.select(session)).status).toBe("unavailable");
});

it("never activates a cancelled picker", async () => {
  const { controller, provider } = createFakeComputerUse();
  provider.beforeSelect = signal => new Promise(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  const pending = controller.select(session);
  expect(controller.getState(session)).toEqual({ status: "selecting" });
  await controller.stop(session);
  expect(await pending).toMatchObject({ status: "idle", reason: "cancelled" });
  expect(provider.releases).toBe(1);
});

it.each(["screen_denied", "input_denied", "cancelled", "timeout"] as const)("handles selection failure %s without authorizing", async code => {
  const { controller, provider, port } = createFakeComputerUse();
  provider.beforeSelect = async () => { throw new ComputerUseProviderError(code); };
  expect(await controller.select(session)).toMatchObject({ status: "idle", reason: code });
  expect(await port.execute(caller, observe)).toMatchObject({ code: "not_selected" });
  expect(provider.inputs).toHaveLength(0);
});

it("rejects unsupported models and forged caller eligibility, including a policy change while capturing", async () => {
  let allowed = false;
  const { controller, provider, port } = createFakeComputerUse({ authorize: () => allowed ? undefined : "vision_required" });
  await controller.select(session);
  expect(await port.execute(caller, observe)).toMatchObject({ code: "vision_required" });
  expect(provider.captures).toHaveLength(0);
  allowed = true;
  provider.beforeCapture = async () => { allowed = false; };
  expect(await port.execute(caller, observe)).toMatchObject({ ok: false, code: "vision_required" });
});

it("does not expose a frame when image metadata differs from the encoded dimensions", async () => {
  const { controller, provider, port } = createFakeComputerUse();
  await controller.select(session);
  provider.image = { ...provider.image, width: 160, height: 100 };
  expect(await port.execute(caller, observe)).toMatchObject({ ok: false, code: "capture_failed" });
});

it("observes an app restored into the foreground and still sends independently after activation", async () => {
  const { controller, provider, port } = createFakeComputerUse();
  provider.foreground = true;
  await controller.select(session);
  const frame = id(await port.execute(caller, observe));
  expect(await port.execute(caller, click(frame))).toMatchObject({ ok: true, delivery: "sent" });
  expect(controller.getState(session)).toMatchObject({ status: "active", mode: "background" });
  expect(provider.inputs).toHaveLength(1);
});

async function interactive(choice: "guide" | "direct-once" = "guide") {
  const fixture = createFakeComputerUse({ reviewDirect: async () => choice });
  const original = fixture.provider.select.bind(fixture.provider);
  const resume = vi.fn(), present = vi.fn(async () => {}), requestDirect = vi.fn(async () => {});
  let unpause!: () => void;
  vi.spyOn(fixture.provider, "select").mockImplementation(async options => {
    unpause = options.onResume!;
    return { ...await original(options), resume, present, prepareDirect: async () => ({ canGuide: true, commit: requestDirect }) };
  });
  await fixture.controller.select(session);
  const frameId = id(await fixture.port.execute(caller, observe));
  return { ...fixture, frameId, resume, present, requestDirect, unpause };
}

it.each(["before", "during", "after"] as const)("reobserves after takeover %s dispatch without replay or reauthorization", async when => {
  const { port, provider, controller, frameId, resume, unpause } = await interactive();
  const pause = () => provider.emit("target_in_use");
  if (when === "before") pause();
  if (when === "during") provider.beforeSend = async () => pause();
  if (when === "after") provider.beforeCapture = async () => { provider.beforeCapture = undefined; pause(); };
  const pending = port.execute(caller, click(frameId));
  await vi.waitFor(() => expect(controller.getState(session).status).toBe("paused"));
  expect(await port.execute(caller, observe)).toMatchObject({ code: "busy" });
  unpause();
  const result = await pending;
  expect(result).toMatchObject({ ok: true, interrupted: when === "after" ? "sent" : "not_sent", delivery: "not_sent" });
  expect(id(result)).not.toBe(frameId);
  expect(provider.inputs).toHaveLength(when === "after" ? 1 : 0);
  expect(provider.selections).toBe(1);
  expect(resume).toHaveBeenCalledOnce();
  expect(await port.execute(caller, click(frameId))).toMatchObject({ code: "stale_frame" });
  await controller.dispose();
});

it("keeps a user's pause across visibility changes and only resumes into a fresh frame", async () => {
  const { port, controller, provider, unpause, resume } = await interactive();
  const normal = provider.image;
  const covered = { ...normal, occluded: true as const };
  provider.image = covered;
  const frame = id(await port.execute(caller, observe));
  controller.pause(session);
  const pending = port.execute(caller, click(frame));
  provider.emit("occluded");
  expect(controller.getState(session)).toMatchObject({ status: "paused", reason: "paused" });
  expect(resume).not.toHaveBeenCalled();
  unpause();
  const resumed = await pending;
  expect(resumed).toMatchObject({ ok: true, interrupted: "not_sent", frame: { occluded: true } });
  expect(id(resumed)).not.toBe(frame);
  expect(await port.execute(caller, click(id(resumed)))).toMatchObject({ code: "feedback_unavailable" });
  provider.image = normal;
  expect(id(await port.execute(caller, observe))).not.toBe(id(resumed));
  expect(provider.inputs).toEqual([]);
  expect(resume).toHaveBeenCalledOnce();
  await controller.dispose();
});

it("resumes even between calls and never sends the next stale click", async () => {
  const { port, controller, provider, frameId, unpause } = await interactive();
  provider.emit("paused");
  unpause();
  expect(await port.execute(caller, click(frameId))).toMatchObject({ ok: true, interrupted: "not_sent" });
  expect(provider.inputs).toEqual([]);
  expect(provider.captures).toEqual([0, 0]);
  await controller.stop(session);
});

it.each(["stop", "abort", "emergency_stop"] as const)("unblocks a paused call on %s and ignores late resume", async end => {
  const { port, provider, controller, frameId, unpause, resume } = await interactive();
  const cancel = new AbortController();
  provider.emit("paused");
  const pending = port.execute({ ...caller, signal: cancel.signal }, click(frameId));
  if (end === "stop") await controller.stop(session);
  else if (end === "abort") cancel.abort();
  else provider.emit("emergency_stop");
  unpause();
  expect(await pending).toMatchObject({ ok: false, delivery: "not_sent" });
  expect(provider.inputs).toEqual([]);
  expect(resume).not.toHaveBeenCalled();
  expect(provider.captures).toHaveLength(1);
});

it.each(["guide", "preview"] as const)("maps %s into the selected window, consumes its frame, and never injects", async action => {
  const { port, provider, controller, frameId, present } = await interactive();
  expect(await port.execute(caller, { action, frameId, x: 2, y: 4 })).toMatchObject({ ok: true, delivery: "not_sent" });
  expect(present).toHaveBeenCalledWith(expect.objectContaining({ kind: action, point: { x: -98.75, y: 27.25 } }));
  expect(provider.inputs).toHaveLength(0);
  expect(await port.execute(caller, click(frameId))).toMatchObject({ code: "stale_frame" });
  await controller.dispose();
});

it("refuses a different target point or changed text when requesting a single direct action", async () => {
  const { port, controller, frameId, requestDirect } = await interactive();
  const next = id(await port.execute(caller, click(frameId)));
  expect(await port.execute(caller, { ...click(next), x: 9, requestDirect: true })).toMatchObject({ code: "forbidden" });
  const typed = id(await port.execute(caller, { action: "type", text: "one", frameId: next }));
  expect(await port.execute(caller, { action: "type", text: "two", requestDirect: true, frameId: typed }))
    .toMatchObject({ code: "forbidden" });
  expect(requestDirect).not.toHaveBeenCalled();
  await controller.dispose();
});

it.each(["complete", "interrupted", "stopped-after-send"] as const)("checks an ineffective click once before a direct decision (%s)", async outcome => {
  const { port, controller, frameId, provider, requestDirect } = await interactive("direct-once");
  const sent = await port.execute(caller, click(frameId));
  expect(sent).toMatchObject({ ok: true, delivery: "sent" });
  const fresh = id(await port.execute(caller, { action: "wait", ms: 1 }));
  expect(fresh).not.toBe(id(sent));
  expect(provider.inputs).toHaveLength(1);
  expect(requestDirect).not.toHaveBeenCalled();
  if (outcome !== "complete") requestDirect.mockImplementationOnce(async () => {
    provider.emit("emergency_stop");
    // Closing a pending native request rejects it. A resolved commit, in
    // contrast, means the provider has already confirmed delivery.
    if (outcome === "interrupted") throw new ComputerUseProviderError("cancelled", "unknown");
  });
  const result = await port.execute(caller, { ...click(fresh), requestDirect: true });
  expect(requestDirect).toHaveBeenCalledExactlyOnceWith("direct-once");
  if (outcome !== "complete") {
    expect(result).toMatchObject({ ok: false, code: "emergency_stop", delivery: outcome === "interrupted" ? "unknown" : "sent" });
    expect(controller.getState(session)).toMatchObject({ status: "idle", reason: "emergency_stop" });
    expect(provider.captures).toHaveLength(3);
  } else {
    expect(result).toMatchObject({ ok: true, delivery: "sent" });
    expect(provider.captures).toHaveLength(4);
    expect(await port.execute(caller, { ...click(id(result)), requestDirect: true })).toMatchObject({ code: "forbidden" });
  }
  expect(provider.inputs).toHaveLength(1);
  await controller.dispose();
});

it("allows only one explicit direct request after a matching independent attempt and honors guidance instead", async () => {
  const { port, controller, frameId, requestDirect, provider } = await interactive();
  const direct = (id: string) => port.execute(caller, { ...click(id), requestDirect: true });
  expect(await direct(frameId)).toMatchObject({ code: "forbidden" });
  const next = id(await port.execute(caller, click(frameId)));
  expect(requestDirect).not.toHaveBeenCalled();
  const guided = await direct(next);
  expect(guided).toMatchObject({ ok: true, guided: true, delivery: "not_sent" });
  expect(await direct(id(guided))).toMatchObject({ code: "forbidden" });
  expect(requestDirect).toHaveBeenCalledExactlyOnceWith("guide");
  expect(provider.inputs).toHaveLength(1);
  await controller.dispose();
});

it.each(["stale_frame", "geometry_changed"] as const)("reobserves after independent target changes (%s) without replay", async code => {
  const { controller, provider, port, frameId } = await active("background");
  provider.beforeSend = vi.fn().mockRejectedValueOnce(new ComputerUseProviderError(code, "not_sent"));
  if (code === "geometry_changed") provider.geometry = { ...provider.geometry, x: 13 };
  const changed = await port.execute(caller, click(frameId));
  expect(changed).toMatchObject({ ok: true, interrupted: "not_sent", delivery: "not_sent" });
  expect(controller.getState(session).status).toBe("active");
  expect(provider.inputs).toHaveLength(0);
  expect(await port.execute(caller, click(frameId))).toMatchObject({ code: "stale_frame" });
  expect(await port.execute(caller, click(id(changed)))).toMatchObject({ delivery: "sent" });
  expect(provider.inputs).toHaveLength(1);
  await controller.dispose();
});

it("keeps isolated input available under session feedback, but refuses visual or direct actions", async () => {
  const { controller, provider, port } = createFakeComputerUse({ sessionFeedback: true });
  const image = provider.image;
  const hidden = { ...image, overlayHidden: true as const };
  provider.image = hidden;
  await controller.select(session);
  const initial = await port.execute(caller, observe);
  expect(initial).toMatchObject({ ok: true, frame: { overlayHidden: true } });
  const frameId = id(initial);
  for (const action of [{ ...click(frameId), action: "guide" }, { ...click(frameId), action: "preview" },
    { ...click(frameId), requestDirect: true }, { ...observe, caption: "Hi" }] as const) {
    expect(await port.execute(caller, action)).toMatchObject({ code: "feedback_unavailable", delivery: "not_sent" });
  }
  provider.image = image;
  const after = await port.execute(caller, click(frameId));
  expect(after).toMatchObject({ ok: true, delivery: "sent" });
  expect(after.ok && after.frame.overlayHidden).toBeUndefined();
  expect(provider.inputs).toHaveLength(1);
  await controller.dispose();
});

it("reports an already delivered click if the window changes during capture, with no replay", async () => {
  const { controller, provider, port, frameId } = await active("background");
  provider.beforeCapture = vi.fn().mockRejectedValueOnce(new ComputerUseProviderError("stale_frame", "not_sent"));
  const fresh = await port.execute(caller, click(frameId));
  expect(fresh).toMatchObject({ ok: true, refreshed: true, interrupted: "sent", delivery: "not_sent" });
  expect(id(fresh)).not.toBe(frameId);
  expect(provider.inputs).toHaveLength(1);
  await controller.dispose();
});

it("does not retry or reobserve an uncertain click on a stale window", async () => {
  const { controller, provider, port, frameId } = await active("background");
  provider.beforeSend = vi.fn().mockRejectedValueOnce(new ComputerUseProviderError("stale_frame", "unknown"));
  provider.beforeCapture = vi.fn();
  expect(await port.execute(caller, click(frameId))).toMatchObject({ ok: false, code: "stale_frame", delivery: "unknown" });
  expect(provider.beforeSend).toHaveBeenCalledOnce();
  expect(provider.beforeCapture).not.toHaveBeenCalled();
  await controller.dispose();
});
