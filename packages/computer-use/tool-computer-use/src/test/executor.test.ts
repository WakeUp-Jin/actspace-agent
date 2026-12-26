import { expect, it } from "vitest";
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
