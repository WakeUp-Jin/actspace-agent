import { describe, expect, it, vi } from "vitest";
import { HAND_DISCONNECT_GRACE_MS, type HandCallParams } from "@actspace/shared/host-protocol";
import { clampPermissionMode } from "../port.js";
import { HandService } from "../service.js";
import { fakeTools, harnessOf, portOf, sessionsOf } from "./fixtures.js";

const call = (overrides: Partial<HandCallParams> = {}) => ({ sessionId: "desk-1", callId: "c1", turnId: "t1", stepId: "s1", toolName: "bash", arguments: { command: "sleep 1" }, permissionMode: "default" as const, ...overrides });
async function permit(service: HandService, device: string, overrides: Partial<HandCallParams> = {}, ceiling?: () => HandCallParams["permissionMode"]): Promise<HandCallParams> {
  const params = call(overrides);
  const value = await service.evaluate(device, params, ceiling);
  if (value.decision === "deny") throw new Error(value.message);
  const { digest, evaluationId } = value;
  const decision: HandCallParams["decision"] = value.decision === "allow" ? { kind: "unneeded", digest }
    : { kind: "manual", digest, askedAt: Date.now(), decidedAt: Date.now() };
  return { ...params, evaluationId, decision };
}
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
async function until(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !condition(); attempt++) await new Promise<void>(resolve => setTimeout(resolve, 5));
  expect(condition()).toBe(true);
}

function setup(options: { port?: Parameters<typeof portOf>[0]; sandbox?: boolean } = {}) {
  const fake = fakeTools();
  const sessions = sessionsOf();
  const service = new HandService({ port: portOf(options.port), sessions, acquire: async () => harnessOf(fake, options.sandbox ?? true) });
  return { fake, sessions, service };
}

describe("hand tool list", () => {
  it("rejects nested non-JSON schemas before advertising hand tools", async () => {
    const { service, fake } = setup();
    Object.assign(fake.definitions[0]!.inputSchema, { properties: { nested: () => null } });
    await expect(service.tools()).rejects.toThrow(/schema/i);
  });
  it("hands out what the Harness registers minus the excluded tools, with a digest that follows the list", async () => {
    const { service, fake } = setup();
    const first = await service.tools();
    expect(first.tools.map(tool => tool.name)).toEqual(["read_file", "bash"]);
    expect(first).toMatchObject({ sandbox: true, workspaceRoot: "/srv/work" });
    fake.definitions.push({ name: "grown_tool", pluginId: "custom.grown", description: "x", inputSchema: { type: "object" }, effects: [], modes: ["agent"], concurrency: "exclusive", sensitiveArgumentPaths: [] });
    const second = await service.tools();
    expect(second.tools.map(tool => tool.name)).toContain("grown_tool");
    expect(second.digest).not.toBe(first.digest);
    expect((await service.tools()).digest).toBe(second.digest);
  });

  it("tells listeners when the registry changes the list, and only then", async () => {
    vi.useFakeTimers();
    try {
      const { service, fake } = setup();
      const seen: string[] = [];
      service.onToolsChanged(digest => seen.push(digest));
      const before = await service.tools();
      fake.change();
      await vi.advanceTimersByTimeAsync(300);
      expect(seen).toEqual([]);
      fake.definitions.push({ name: "grown_tool", pluginId: "custom.grown", description: "x", inputSchema: { type: "object" }, effects: [], modes: ["agent"], concurrency: "exclusive", sensitiveArgumentPaths: [] });
      fake.change();
      await vi.advanceTimersByTimeAsync(300);
      expect(seen).toHaveLength(1);
      expect(seen[0]).not.toBe(before.digest);
      // A second reader sees the removal before the registry debounce fires.
      fake.definitions.pop();
      fake.change();
      expect((await service.tools()).digest).toBe(before.digest);
      expect(seen).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(300);
      expect(seen).toEqual([seen[0], before.digest]);
      fake.change();
      await vi.advanceTimersByTimeAsync(300);
      expect(seen).toHaveLength(2);
      service.dispose();
    } finally { vi.useRealTimers(); }
  });

  it.each([true, false])("announces a restored list only if the intermediate list was read (read=%s)", async read => {
    vi.useFakeTimers();
    const { service, fake } = setup();
    try {
      const seen: string[] = [];
      service.onToolsChanged(digest => seen.push(digest));
      const initial = await service.tools();
      fake.definitions.push({ ...fake.definitions[0]!, name: "temporary" });
      fake.change();
      if (read) {
        const snapshots = await Promise.all(Array.from({ length: 20 }, () => service.tools()));
        for (const snapshot of snapshots) expect(snapshot.tools.map(tool => tool.name)).toContain("temporary");
      }
      await vi.advanceTimersByTimeAsync(100);
      fake.definitions.pop();
      fake.change();
      // A later reader already sees A again. The readers holding B still need the final notification.
      expect((await service.tools()).digest).toBe(initial.digest);
      await vi.advanceTimersByTimeAsync(199);
      expect(seen).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(seen).toEqual(read ? [initial.digest] : []);
      fake.change();
      await vi.advanceTimersByTimeAsync(200);
      expect(seen).toHaveLength(read ? 1 : 0);
    } finally { service.dispose(); vi.useRealTimers(); }
  });

  it.each(["slow release", "failed acquire", "slow unread snapshot"])("publishes only the final catalog after a %s during recheck", async mode => {
    vi.useFakeTimers();
    const fake = fakeTools();
    const held = Promise.withResolvers<void>();
    const acquire = vi.fn(async () => harnessOf(fake));
    const service = new HandService({ port: portOf(), sessions: sessionsOf(), acquire });
    try {
      const seen: string[] = [];
      service.onToolsChanged(digest => seen.push(digest));
      const initial = await service.tools();
      fake.definitions.push({ ...fake.definitions[0]!, name: "temporary" });
      fake.change();
      const expected = mode === "slow unread snapshot" ? [] : [initial.digest];
      if (expected.length) expect((await service.tools()).digest).not.toBe(initial.digest);
      if (mode !== "failed acquire") {
        acquire.mockResolvedValueOnce({ ...harnessOf(fake), release: () => held.promise });
        await vi.advanceTimersByTimeAsync(200);
      } else {
        acquire.mockRejectedValueOnce(new Error("lease unavailable"));
      }
      fake.definitions.pop();
      fake.change();
      await vi.advanceTimersByTimeAsync(800);
      expect(seen).toEqual(expected);
      held.resolve();
      await vi.advanceTimersByTimeAsync(800);
      expect(seen).toEqual(expected);
      fake.change();
      await vi.advanceTimersByTimeAsync(250);
      expect(seen).toEqual(expected);
    } finally { held.resolve(); service.dispose(); vi.useRealTimers(); }
  });

  it("reports whether the server has a sandbox", async () => {
    expect((await setup({ sandbox: false }).service.tools()).sandbox).toBe(false);
  });
});

describe("permission clamp", () => {
  it("lets full access through only when both the desktop and the server ceiling are full access; auto-review counts as default", () => {
    expect(clampPermissionMode("full-access", "default")).toBe("default");
    expect(clampPermissionMode("full-access", "full-access")).toBe("full-access");
    expect(clampPermissionMode("auto-review", "full-access")).toBe("default");
    expect(clampPermissionMode("default", "full-access")).toBe("default");
  });

  it("judges a desktop session in full access as default before the Tool Runtime sees it", async () => {
    const { service, fake } = setup();
    const done = service.call("device-a", await permit(service, "device-a", { permissionMode: "full-access", callId: "full" }));
    await tick(); await tick();
    expect(fake.calls[1]!.environment.permissionMode).toBe("default");
    fake.calls[1]!.finish();
    await done;
    const evaluated = await service.evaluate("device-a", { callId: "test", sessionId: "desk-1", toolName: "read_file", arguments: {}, permissionMode: "auto-review" });
    expect(evaluated).toMatchObject({ decision: "allow" });
    expect(fake.calls.at(-1)!.environment.permissionMode).toBe("default");
  });

  it("keeps full access when the server allows it", async () => {
    const { service, fake } = setup({ port: { permissionCeiling: "full-access" } });
    const done = service.call("device-a", await permit(service, "device-a", { permissionMode: "full-access" }));
    await tick(); await tick();
    expect(fake.calls[1]!.environment.permissionMode).toBe("full-access");
    fake.calls[1]!.finish();
    await done;
  });
});

describe("hand.evaluate", () => {
  it("checks each shell independently of the general sandbox status", async () => {
    const fake = fakeTools(["bash", "pwsh"]);
    fake.setStage("ask");
    const status = vi.fn(async (_purpose: "tool", tool?: "bash" | "pwsh") => ({ available: tool !== "bash" }));
    const service = new HandService({ port: portOf(), sessions: sessionsOf(), acquire: async () => ({ ...harnessOf(fake), sandbox: { status } }) });
    expect((await service.tools()).sandbox).toBe(true);
    for (const toolName of ["bash", "pwsh"]) {
      const result = await service.evaluate("d", { sessionId: "s", callId: toolName, toolName, arguments: {}, permissionMode: "default" });
      expect(status).toHaveBeenCalledWith("tool", toolName);
      expect(result).toMatchObject({ decision: "ask", noSandbox: toolName === "bash" });
    }
  });

  it("answers allow, ask (with the request and the sandbox fact) and deny, and refuses excluded or unknown tools", async () => {
    const { service, fake } = setup({ sandbox: false });
    expect(await service.evaluate("d", { sessionId: "s", callId: "preview", toolName: "read_file", arguments: {}, permissionMode: "default" })).toMatchObject({ decision: "allow" });
    fake.setStage("ask");
    expect(await service.evaluate("d", { sessionId: "s", callId: "preview", toolName: "bash", arguments: {}, permissionMode: "default" })).toMatchObject({ decision: "ask", noSandbox: true, reasons: [{ code: "outside-workspace" }] });
    fake.setStage("deny");
    expect(await service.evaluate("d", { sessionId: "s", callId: "preview", toolName: "bash", arguments: {}, permissionMode: "default" })).toEqual({ decision: "deny", code: "POLICY_DENIED", message: "blocked" });
    expect(await service.evaluate("d", { sessionId: "s", callId: "preview", toolName: "present", arguments: {}, permissionMode: "default" })).toMatchObject({ decision: "deny", code: "TOOL_NOT_FOUND" });
    expect(await service.evaluate("d", { sessionId: "s", callId: "preview", toolName: "nope", arguments: {}, permissionMode: "default" })).toMatchObject({ decision: "deny", code: "TOOL_NOT_FOUND" });
  });
});

describe("hand.call", () => {
  it("executes one callId once: a second call and hand.result get the same result", async () => {
    const { service, fake } = setup();
    const params = await permit(service, "d");
    fake.calls.length = 0;
    const first = service.call("d", params);
    const second = service.call("d", params);
    expect(second).toBe(first);
    await tick(); await tick();
    expect(fake.calls).toHaveLength(1);
    const pending = service.result("d", { sessionId: "desk-1", callId: "c1" });
    fake.calls[0]!.finish();
    const result = await first;
    expect(result).toMatchObject({ callId: "c1", status: "completed" });
    expect(await pending).toEqual({ found: true, result });
    expect(service.call("d", params)).toBe(first);
    expect(fake.calls).toHaveLength(1);
    // Another device or another desktop session is another call.
    expect(await service.result("other", { sessionId: "desk-1", callId: "c1" })).toEqual({ found: false });
    expect(await service.result("d", { sessionId: "desk-1", callId: "never" })).toEqual({ found: false });
  });

  it("refuses a tool that is excluded or unknown", async () => {
    const { service } = setup();
    for (const toolName of ["present", "nope"]) {
      const params = await permit(service, "d", { callId: toolName });
      expect(await service.call("d", { ...params, toolName })).toMatchObject({ recheck: { decision: "deny", code: "TOOL_NOT_FOUND" } });
    }
  });

  it("turns a matching approval into once or session, and refuses missing approval", async () => {
    const { service, fake } = setup();
    fake.setStage("ask");
    const params = await permit(service, "d");
    const { digest } = params.decision;
    expect(await service.call("d", { ...params, decision: { kind: "unneeded", digest } })).toMatchObject({ recheck: { code: "HAND_DECISION" } });
    for (const kind of ["session", "once"]) {
      const approved = await permit(service, "d", { callId: kind });
      const grant = kind === "session" ? { suggestionId: `${approved.decision.digest}-0` } : undefined;
      const done = service.call("d", { ...approved, sessionGrant: grant });
      await tick();
      const current = fake.calls.at(-1)!;
      const request = { requestId: "r1", callId: kind, toolName: "bash", grantSuggestions: [{ suggestionId: "sg-1" }] } as never;
      const broker = current.environment.approvalBroker!;
      expect(await broker.requestApproval(request, new AbortController().signal)).toMatchObject(kind === "session" ? { kind, suggestionId: "sg-1" } : { kind });
      expect(await broker.requestApproval(request, new AbortController().signal)).toMatchObject({ kind: "deny" });
      current.finish();
      await done;
    }
  });


  it("writes the call into a hidden hand session that follows the journal rules", async () => {
    const { service, fake, sessions } = setup();
    const first = await permit(service, "d", { callId: "a" });
    const second = await permit(service, "d", { callId: "b", arguments: { command: "sleep 2" } });
    fake.calls.length = 0;
    const a = service.call("d", first);
    const b = service.call("d", second);
    await until(() => fake.calls.length === 2);
    // The second call finishes first; its result waits for the first.
    fake.calls[1]!.finish();
    await tick(); await tick();
    fake.calls[0]!.finish();
    await Promise.all([a, b]);
    const handId = service.handSessionId("d", "desk-1");
    expect(service.isHandSession(handId)).toBe(true);
    expect(service.isHandSession("desk-1")).toBe(false);
    const types = sessions.all.get(handId)!.journal.events.filter(event => ["tool/call", "tool/result", "turn/end"].includes(event.type)).map(event => `${event.type}:${(event.data as { callId?: string }).callId ?? ""}`);
    expect(types).toEqual(["tool/call:a", "tool/call:b", "tool/result:a", "tool/result:b", "turn/end:"]);
  });
});

describe("hand.cancel", () => {
  it("ends a running call as aborted, and does nothing for a finished or unknown one", async () => {
    const { service, fake } = setup();
    const params = await permit(service, "d");
    fake.calls.length = 0;
    const running = service.call("d", params);
    await tick(); await tick();
    expect(await service.cancel("d", { sessionId: "desk-1", callId: "c1" })).toEqual({ cancelled: true });
    expect(await running).toMatchObject({ status: "aborted" });
    expect(fake.calls).toHaveLength(1);
    expect(await service.cancel("d", { sessionId: "desk-1", callId: "c1" })).toEqual({ cancelled: false });
    expect(await service.cancel("d", { sessionId: "desk-1", callId: "unknown" })).toEqual({ cancelled: false });
  });
});

describe("disconnect", () => {
  it(`voids a running call as outcome-unknown after ${HAND_DISCONNECT_GRACE_MS / 1000} seconds without the device`, async () => {
    vi.useFakeTimers();
    try {
      const { service, fake } = setup();
      const params = await permit(service, "d");
      fake.calls.length = 0;
      const running = service.call("d", params);
      await vi.advanceTimersByTimeAsync(10);
      service.deviceDisconnected("d");
      await vi.advanceTimersByTimeAsync(HAND_DISCONNECT_GRACE_MS - 1000);
      expect(await service.result("d", { sessionId: "desk-1", callId: "c1" }, AbortSignal.timeout(1)).catch(() => "pending")).toBe("pending");
      await vi.advanceTimersByTimeAsync(2000);
      const result = await running;
      expect(result).toMatchObject({ status: "outcome-unknown", failure: { code: "HAND_DISCONNECTED" } });
      expect(fake.calls[0]!.cancelled).toMatchObject({ outcomeUnknown: true });
      expect(await service.result("d", { sessionId: "desk-1", callId: "c1" })).toEqual({ found: true, result });
    } finally { vi.useRealTimers(); }
  });

  it("keeps the call when the device is back in time", async () => {
    vi.useFakeTimers();
    try {
      const { service, fake } = setup();
      const params = await permit(service, "d");
      fake.calls.length = 0;
      const running = service.call("d", params);
      await vi.advanceTimersByTimeAsync(10);
      service.deviceDisconnected("d");
      await vi.advanceTimersByTimeAsync(10_000);
      service.deviceConnected("d");
      await vi.advanceTimersByTimeAsync(HAND_DISCONNECT_GRACE_MS * 2);
      expect(fake.calls[0]!.cancelled).toEqual({});
      fake.calls[0]!.finish();
      expect(await running).toMatchObject({ status: "completed" });
    } finally { vi.useRealTimers(); }
  });

  it("does not start a timer for a device with nothing running", async () => {
    vi.useFakeTimers();
    try {
      const { service } = setup();
      service.deviceDisconnected("idle");
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});

it("uses the live pairing ceiling in evaluate and call, independently for each service", async () => {
  const { service, fake } = setup();
  let mode: HandCallParams["permissionMode"] = "full-access";
  const allowed = () => mode;
  const request = await permit(service, "A", { permissionMode: "full-access" }, allowed);
  expect(fake.calls.at(-1)?.environment.permissionMode).toBe("full-access");
  const running = service.call("A", request, allowed);
  await until(() => fake.calls.length === 2);
  const stage = fake.calls.at(-1)!;
  expect(stage.environment.permissionMode).toBe("full-access");
  expect(stage.environment.isToolAllowedNow?.("bash")).toBe(true);
  mode = "default";
  expect(stage.environment.isToolAllowedNow?.("bash")).toBe(false);
  stage.finish();
  await running;
  await service.evaluate("B", request, () => "default");
  expect(fake.calls.at(-1)?.environment.permissionMode).toBe("default");
  service.dispose();
});
