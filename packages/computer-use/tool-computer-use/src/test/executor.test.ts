import { expect, it, vi } from "vitest";
import { ComputerUseProviderError } from "@actspace/computer-use";
import { COMPUTER_USE_RENDERER_ID } from "@actspace/shared";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { fixture, preview, text } from "./fixture.js";

it("stores one PNG with the original call owner, emits a safe preview and consumes a frame once in a batch", async () => {
  const { controller, run, batch, files, provider, ctx } = await fixture();
  await controller.select("s");
  const first = await run({ action: "screenshot" });
  expect(first.status).toBe("completed");
  const { frameId, artifactId } = preview(first).frame!;
  expect(first.renderer).toMatchObject({ id: COMPUTER_USE_RENDERER_ID, schemaVersion: 1, props: {
    action: "screenshot", delivery: "not_sent", frame: { width: 320, height: 200, historical: false },
  } });
  expect(files.get(artifactId)?.owner).toEqual({ name: "computer_use", pluginId: "actspace.computer-use", callId: first.callId, sessionId: "s" });
  expect(first.modelOutput).toMatchObject([{ type: "text" }, { type: "artifact", artifact: first.artifacts[0], imageHistory: { frameId, limit: 3, kind: "capture" } }]);
  expect(text(first)).toContain(frameId);
  const body = "测试输入。Example! /private/path";
  const input = { action: "type", text: body, frameId };
  const [sent, stale] = await batch([input, input]);
  expect(preview(sent)).toMatchObject({ action: "type", delivery: "sent", frame: { historical: false } });
  expect(text(sent)).toContain("Verify the effect");
  expect(text(sent)).not.toContain("succeeded");
  expect(preview(sent).frame?.frameId).not.toBe(frameId);
  expect(stale.failure?.code).toBe("stale_frame");
  expect(provider.inputs).toEqual([{ action: "type", text: body }]);
  expect(provider.captures).toHaveLength(2);
  expect(JSON.stringify([first, sent, stale])).not.toMatch(/测试输入|private|iVBOR|Test window|window-instance|base64/);
  await controller.dispose();
  await ctx.fiber.dispose();
});

it.each(["default", "auto-review", "full-access"] as const)("enforces Host, scope and parameter checks in %s mode", async permissionMode => {
  const { state, runtime, controller, run, provider, ctx } = await fixture();
  const scope = { permissionMode };
  expect((await run({ action: "screenshot" }, scope)).failure?.code).toBe("not_selected");
  await controller.select("s");
  const invalid: RuntimeJsonValue[] = [
    { action: "screenshot", target: 42 },
    { action: "screenshot", mode: "foreground" },
    { action: "type", text: "injection", frameId: "f", x: 1 },
    { action: "key", key: "Command+Tab", frameId: "f" },
    { action: "drag", from: { x: 1, y: 1 }, frameId: "f" },
    { action: "wait", ms: 6000 },
    { action: "click", x: 1, y: 2, frameId: "f", button: "right", count: 2 },
  ];
  for (const args of invalid) expect((await run(args, scope)).status).not.toBe("completed");
  expect((await run({ action: "screenshot" }, { ...scope, hostCapabilities: new Set() })).failure?.code).toBe("CAPABILITY_DENIED");
  expect((await run({ action: "screenshot" }, { ...scope, allowedToolNames: new Set() })).failure?.code).toBe("TOOL_SCOPE_DENIED");
  expect((await run({ action: "screenshot" }, { ...scope, confirmAdmission: async () => false })).failure?.code).toBe("ADMISSION_PENDING");
  state.denied = "vision_required";
  const denied = await run({ action: "screenshot" }, scope);
  expect(text(denied)).toContain("vision-capable");
  expect(denied.artifacts).toEqual([]);
  state.denied = "forbidden";
  for (const action of ["screenshot", "list_frames", "recall_frame"]) {
    const result = await run(action === "recall_frame" ? { action, frameId: "f" } : { action }, scope);
    expect(result.failure?.code).toBe("forbidden");
  }
  expect(provider.captures).toHaveLength(0);
  expect(provider.inputs).toHaveLength(0);
  state.disabled = true;
  expect(runtime.registry.listDefinitions()).toEqual([]);
  expect(() => runtime.registry.capture("computer_use")).toThrow();
  await controller.dispose();
  await ctx.fiber.dispose();
});

it("returns the covered window image with bounded observation advice, never a fictitious resume control", async () => {
  const { controller, run, provider, ctx } = await fixture();
  try {
    await controller.select("s");
    const normal = provider.image;
    const covered = { ...normal, occluded: true as const };
    provider.image = covered;
    const first = await run({ action: "screenshot" });
    expect(first.artifacts).toHaveLength(1);
    expect(text(first)).toMatch(/read-only.*wait once/i);
    const input = await run({ action: "click", x: 8, y: 9, frameId: preview(first).frame!.frameId });
    expect(input.failure?.code).toBe("feedback_unavailable");
    expect(text(first) + text(input)).not.toMatch(/resume|permission settings|paused/i);
    expect(provider.inputs).toHaveLength(0);
    const stillCovered = await run({ action: "wait", ms: 100 });
    expect(text(stillCovered)).toMatch(/read-only.*stop/i);
    expect(text(stillCovered)).not.toMatch(/wait once|resume/i);
    provider.image = normal;
    const fresh = await run({ action: "wait", ms: 100 });
    expect(preview(fresh).frame!.frameId).not.toEqual(preview(first).frame!.frameId);
    expect(text(fresh)).not.toContain("read-only");
  } finally {
    await controller.dispose();
    await ctx.fiber.dispose();
  }
});

it("stops after one recheck when an older helper reports occlusion without a frame", async () => {
  const { controller, run, provider, ctx } = await fixture();
  try {
    await controller.select("s");
    provider.beforeCapture = vi.fn().mockRejectedValue(new ComputerUseProviderError("occluded", "not_sent"));
    const first = await run({ action: "screenshot" });
    expect(text(first)).toMatch(/read-only.*wait once/i);
    const recheck = await run({ action: "wait", ms: 100 });
    expect(recheck.failure).toMatchObject({ code: "feedback_unavailable", retryable: false });
    expect(text(recheck)).toMatch(/read-only.*stop/i);
    expect(text(recheck)).not.toMatch(/wait once|resume|paused/i);
    expect(provider.inputs).toEqual([]);
  } finally {
    await controller.dispose();
    await ctx.fiber.dispose();
  }
});

it.each(["background_unavailable", "target_in_use"] as const)("explains %s without suggesting activation, replay or a change of mode", async code => {
  const { controller, run, provider, ctx } = await fixture();
  try {
    await controller.select("s");
    const frameId = preview(await run({ action: "screenshot" })).frame!.frameId;
    provider.emit(code);
    const result = await run({ action: "key", frameId, key: "Enter" });
    expect(result.failure).toMatchObject({ code, retryable: false });
    expect(preview(result)).toEqual({ action: "key", code, delivery: "not_sent" });
    expect(text(result)).toContain("Wait for the user to resume");
    expect(text(result)).not.toContain("foreground");
    expect(provider.inputs).toEqual([]);
    expect(provider.selections).toBe(1);
  } finally {
    await controller.dispose();
    await ctx.fiber.dispose();
  }
});

it("rechecks mode, scope and local authority after admission even for a previously valid input", async () => {
  const { controller, run, provider, ctx, state } = await fixture();
  await controller.select("s");
  const frameId = preview(await run({ action: "screenshot" })).frame!.frameId;
  const input = { action: "key", frameId, key: "Enter" };
  const blocked = await run(input, { permissionMode: "full-access", blockedToolMessage: () => "Not available to this agent" });
  expect(blocked.failure?.code).toBe("SUBAGENT_TOOL_BLOCKED");
  let allowed = true;
  const denied = await run(input, {
    isToolAllowedNow: () => allowed,
    confirmAdmission: async () => { allowed = false; return true; },
  });
  expect(denied.failure?.code).toBe("AGENT_MODE_DENIED");
  let full = true;
  const changed = await run(input, {
    permissionMode: () => full ? "full-access" : "default",
    confirmAdmission: async () => { full = false; return true; },
  });
  expect(changed.failure?.code).toBe("PERMISSION_STATE_CHANGED");
  const revoked = await run(input, {
    permissionMode: "full-access",
    confirmAdmission: async () => { state.denied = "forbidden"; return true; },
  });
  expect(revoked.failure?.code).toBe("forbidden");
  expect(provider.captures).toHaveLength(1);
  expect(provider.inputs).toEqual([]);
  await controller.dispose();
  await ctx.fiber.dispose();
});

it("requires a fresh observation after explicit resume and does not replay after capture or storage failure", async () => {
  const { controller, run, provider, ctx } = await fixture();
  await controller.select("s");
  const first = await run({ action: "screenshot" });
  const key = { action: "key", key: "Enter", frameId: preview(first).frame!.frameId };
  provider.emit("focus_lost");
  expect(preview(await run(key))).toMatchObject({ code: "paused", delivery: "not_sent" });
  controller.resume("s");
  expect(preview(await run(key)).code).toBe("stale_frame");
  const next = await run({ action: "wait", ms: 1 });
  expect(provider.inputs).toHaveLength(0);
  provider.beforeCapture = async () => { throw new ComputerUseProviderError("capture_failed"); };
  const click = { action: "click", x: 0, y: 0, frameId: preview(next).frame!.frameId };
  const failed = await run(click);
  expect(preview(failed)).toMatchObject({ code: "capture_failed", delivery: "sent" });
  expect(failed.failure?.retryable).toBe(false);
  expect(text(failed)).toContain("Do not replay");
  expect(preview(await run(click)).code).toBe("stale_frame");
  provider.beforeCapture = undefined;
  const last = await run({ action: "screenshot" });
  const storage = await run({ ...key, frameId: preview(last).frame!.frameId }, { createArtifact: async () => { throw new Error("/private/image.png"); } });
  expect(preview(storage)).toMatchObject({ code: "capture_failed", delivery: "sent" });
  expect(JSON.stringify(storage)).not.toContain("/private");
  expect(provider.inputs).toHaveLength(2);
  await controller.dispose();
  await ctx.fiber.dispose();
});

it.each(["not_sent", "unknown", "sent"] as const)("ends an emergency-stopped run without asking for reauthorization (%s)", async delivery => {
  const { controller, run, provider, ctx } = await fixture();
  await controller.select("s");
  const frameId = preview(await run({ action: "screenshot" })).frame!.frameId;
  provider.beforeSend = async () => { throw new ComputerUseProviderError("emergency_stop", delivery); };
  const result = await run({ action: "click", x: 2, y: 1, frameId });
  expect(preview(result)).toMatchObject({ code: "emergency_stop", delivery });
  expect(result.failure?.retryable).toBe(false);
  expect(text(result)).toContain("Do not replay");
  expect(text(result)).toContain("Do not request another screenshot");
  expect(text(result)).not.toContain("restores access");
  expect(provider.captures).toHaveLength(1);
  await ctx.fiber.dispose();
});

it("reports uncertain delivery without leaking provider diagnostics or retrying", async () => {
  const { controller, run, provider, ctx } = await fixture();
  await controller.select("s");
  const frameId = preview(await run({ action: "screenshot" })).frame!.frameId;
  provider.beforeSend = async () => { throw new Error("typed secret at /private/path"); };
  const result = await run({ action: "move", x: 2, y: 1, frameId });
  expect(preview(result)).toMatchObject({ code: "disconnected", delivery: "unknown" });
  expect(result.failure?.retryable).toBe(false);
  expect(text(result)).toContain("Do not replay");
  expect(JSON.stringify(result)).not.toMatch(/secret|private/);
  expect(provider.captures).toHaveLength(1);
  await ctx.fiber.dispose();
});

it.each([
  ["application_changed", "quit and reopen"],
  ["application_not_found", "exact name"],
  ["window_unavailable", "restore one window"],
] as const)("gives actionable recovery advice for %s without sending input", async (code, advice) => {
  const { state, run, provider, ctx } = await fixture();
  state.denied = code;
  const result = await run({ action: "screenshot" });
  expect(text(result)).toContain(advice);
  expect(preview(result)).toMatchObject({ code, delivery: "not_sent" });
  expect(provider.inputs).toEqual([]);
  await ctx.fiber.dispose();
});

it("requires a current live observation before showing a caption and keeps it out of image history", async () => {
  const { controller, run, provider, ctx } = await fixture();
  await controller.select("s");
  const caption = "已开始播放";
  expect((await run({ action: "screenshot", caption })).failure?.code).toBe("stale_frame");
  await run({ action: "screenshot" });
  for (const extra of [{ caption: "one\ntwo" }, { caption, application: "Other", purpose: "Switch" }]) {
    expect((await run({ action: "screenshot", ...extra })).status).not.toBe("completed");
  }
  const result = await run({ action: "screenshot", caption });
  expect(result.status).toBe("completed");
  expect(JSON.stringify(result.modelOutput)).not.toContain(caption);
  expect(provider.inputs).toHaveLength(0);
  expect(provider.captures).toHaveLength(2);
  await controller.dispose();
  await ctx.fiber.dispose();
});

it("guides a continuous visual sequence without replaying input or keeping live hints in history", async () => {
  const { controller, provider, run, ctx, files } = await fixture();
  await controller.select("s");
  let current = preview(await run({ action: "screenshot" })).frame!.frameId;
  const actions = [
    { action: "click", x: 1, y: 20 }, { action: "type", text: "示例K9" }, { action: "key", key: "Enter" },
  ] as const;
  for (const [index, action] of actions.entries()) {
    const visual = (["unchanged", "settled", "changing"] as const)[index];
    Object.assign(provider.image, { visual });
    const result = await run({ ...action, frameId: current });
    expect(text(result)).toContain("visual=" + visual);
    expect(text(result)).toContain("Verify the effect");
    const next = preview(result).frame!.frameId;
    expect(next).not.toBe(current);
    expect((await run({ ...action, frameId: current })).failure?.code).toBe("stale_frame");
    expect(text(await run({ action: "recall_frame", frameId: next }))).not.toContain("visual=");
    current = next;
  }
  expect(provider.inputs).toHaveLength(3);
  expect(files.size).toBe(4);
  await controller.dispose();
  await ctx.fiber.dispose();
});

it("recovers missing background focus by fresh observation and a deliberate click without a new grant", async () => {
  const { controller, provider, run, ctx } = await fixture();
  await controller.select("s");
  const first = preview(await run({ action: "screenshot" })).frame!.frameId;
  provider.beforeSend = async () => { throw new ComputerUseProviderError("input_focus_required", "not_sent"); };
  const action = { action: "type", text: "K9中", frameId: first };
  const refusal = await run(action);
  expect(refusal.failure?.code).toBe("input_focus_required");
  expect(text(refusal)).toMatch(/fresh screenshot.*single left click/);
  expect(controller.getState("s").status).toBe("active");
  expect(provider.inputs).toHaveLength(0);
  provider.beforeSend = undefined;
  expect((await run(action)).failure?.code).toBe("stale_frame");
  const frameId = preview(await run({ action: "screenshot" })).frame!.frameId;
  const focused = preview(await run({ action: "click", x: 130, y: 132, frameId })).frame!.frameId;
  expect((await run({ ...action, frameId: focused })).status).toBe("completed");
  expect(provider.selections).toBe(1);
  expect(provider.inputs.map(item => item.action)).toEqual(["click", "type"]);
  await controller.dispose();
  await ctx.fiber.dispose();
});

it("keeps demonstrations, guidance and resumed screenshots distinct from input in the tool journal", async () => {
  const { provider, controller, run, ctx } = await fixture();
  const select = provider.select.bind(provider);
  const present = vi.fn(async () => {});
  vi.spyOn(provider, "select").mockImplementation(async options => ({
    ...await select(options), present, resume: vi.fn(), prepareDirect: async () => ({ canGuide: true, commit: async () => {} }),
  }));
  await controller.select("s");
  try {
    let frameId = preview(await run({ action: "screenshot", activity: "search_music" })).frame!.frameId;
    for (const action of ["preview", "guide"]) {
      const result = await run({ action, x: 10, y: 30, frameId });
      expect(preview(result)).toMatchObject({ action, delivery: "not_sent" });
      frameId = preview(result).frame!.frameId;
    }
    expect(present).toHaveBeenCalledTimes(2);
    expect(provider.inputs).toEqual([]);
    const click = { action: "click", x: 12, y: 30 };
    await run({ ...click, frameId });
    frameId = preview(await run({ action: "wait", ms: 1 })).frame!.frameId;
    const guide = await run({ ...click, frameId, requestDirect: true });
    expect(preview(guide)).toMatchObject({ action: "guide", delivery: "not_sent" });
    expect(text(guide)).toContain("user chose guidance");
    provider.emit("target_in_use");
    controller.resume("s");
    const fresh = await run({ ...click, frameId: preview(guide).frame!.frameId });
    expect(preview(fresh)).toMatchObject({ action: "screenshot", delivery: "not_sent" });
    expect(text(fresh)).toContain("User resumed");
    expect(provider.inputs).toHaveLength(1);
    expect(text(await run({ action: "list_frames" }))).toContain("preview");
  } finally {
    await controller.dispose();
    await ctx.fiber.dispose();
  }
});

it("reports usable independent input and explains a fresh frame without inventing a pause", async () => {
  const { controller, provider, run, ctx } = await fixture();
  try {
    await controller.select("s");
    const hidden = { ...provider.image, overlayHidden: true as const };
    provider.image = hidden;
    const initial = await run({ action: "screenshot" });
    expect(text(initial)).toContain("Independent input is available");
    expect(text(initial)).not.toContain("read-only");
    const label = await run({ action: "screenshot", caption: "进度" });
    expect(label.failure?.code).toBe("feedback_unavailable");
    expect(text(label)).not.toContain("read-only");
    expect(text(label)).toContain("requires a visible overlay");
    const frameId = preview(initial).frame!.frameId;
    provider.beforeSend = vi.fn().mockRejectedValueOnce(new ComputerUseProviderError("stale_frame", "not_sent"));
    const fresh = await run({ action: "click", frameId, x: 4, y: 4 });
    expect(text(fresh)).toContain("Replan");
    expect(text(fresh)).not.toContain("User resumed");
    expect(preview(fresh).frame!.frameId).not.toBe(frameId);
    expect(provider.inputs).toEqual([]);
  } finally {
    await controller.dispose();
    await ctx.fiber.dispose();
  }
});
