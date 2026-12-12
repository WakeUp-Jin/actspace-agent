import { describe, expect, it, vi } from "vitest";
import { HAND_DISCONNECT_GRACE_MS, type HandCallParams } from "@actspace/shared/host-protocol";
import { clampPermissionMode } from "../port.js";
import { HandService } from "../service.js";
import { fakeTools, harnessOf, portOf, sessionsOf } from "./fixtures.js";

const call = (overrides: Partial<HandCallParams> = {}): HandCallParams => ({ sessionId: "desk-1", callId: "c1", turnId: "t1", stepId: "s1", toolName: "bash", arguments: { command: "sleep 1" }, permissionMode: "default", approved: true, ...overrides });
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
      service.dispose();
    } finally { vi.useRealTimers(); }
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
    const done = service.call("device-a", call({ permissionMode: "full-access", callId: "full" }));
    await tick(); await tick();
    expect(fake.calls[0]!.environment.permissionMode).toBe("default");
    fake.calls[0]!.finish();
    await done;
    const evaluated = await service.evaluate("device-a", { sessionId: "desk-1", toolName: "read_file", arguments: {}, permissionMode: "auto-review" });
    expect(evaluated).toEqual({ decision: "allow" });
    expect(fake.calls.at(-1)!.environment.permissionMode).toBe("default");
  });

  it("keeps full access when the server allows it", async () => {
    const { service, fake } = setup({ port: { permissionCeiling: "full-access" } });
    const done = service.call("device-a", call({ permissionMode: "full-access" }));
    await tick(); await tick();
    expect(fake.calls[0]!.environment.permissionMode).toBe("full-access");
    fake.calls[0]!.finish();
    await done;
  });
});

describe("hand.evaluate", () => {
  it("answers allow, ask (with the request and the sandbox fact) and deny, and refuses excluded or unknown tools", async () => {
    const { service, fake } = setup({ sandbox: false });
    expect(await service.evaluate("d", { sessionId: "s", toolName: "read_file", arguments: {}, permissionMode: "default" })).toEqual({ decision: "allow" });
    fake.setStage("ask");
    expect(await service.evaluate("d", { sessionId: "s", toolName: "bash", arguments: {}, permissionMode: "default" })).toMatchObject({ decision: "ask", noSandbox: true, reasons: [{ code: "outside-workspace" }] });
    fake.setStage("deny");
    expect(await service.evaluate("d", { sessionId: "s", toolName: "bash", arguments: {}, permissionMode: "default" })).toEqual({ decision: "deny", code: "POLICY_DENIED", message: "blocked" });
    expect(await service.evaluate("d", { sessionId: "s", toolName: "present", arguments: {}, permissionMode: "default" })).toMatchObject({ decision: "deny", code: "TOOL_NOT_FOUND" });
    expect(await service.evaluate("d", { sessionId: "s", toolName: "nope", arguments: {}, permissionMode: "default" })).toMatchObject({ decision: "deny", code: "TOOL_NOT_FOUND" });
  });
});

describe("hand.call", () => {
  it("executes one callId once: a second call and hand.result get the same result", async () => {
    const { service, fake } = setup();
    const first = service.call("d", call());
    const second = service.call("d", call());
    expect(second).toBe(first);
    await tick(); await tick();
    expect(fake.calls).toHaveLength(1);
    const pending = service.result("d", { sessionId: "desk-1", callId: "c1" });
    fake.calls[0]!.finish();
    const result = await first;
    expect(result).toMatchObject({ callId: "c1", status: "completed" });
    expect(await pending).toEqual({ found: true, result });
    expect(service.call("d", call())).toBe(first);
    expect(fake.calls).toHaveLength(1);
    // Another device or another desktop session is another call.
    expect(await service.result("other", { sessionId: "desk-1", callId: "c1" })).toEqual({ found: false });
    expect(await service.result("d", { sessionId: "desk-1", callId: "never" })).toEqual({ found: false });
  });

  it("refuses a tool that is excluded or unknown", async () => {
    const { service } = setup();
    expect(await service.call("d", call({ callId: "x", toolName: "present" }))).toMatchObject({ status: "failed", failure: { code: "TOOL_NOT_FOUND" } });
    expect(await service.call("d", call({ callId: "y", toolName: "nope" }))).toMatchObject({ status: "failed", failure: { code: "TOOL_NOT_FOUND" } });
  });

  it("turns an approval into once or session, and a missing approval into a refusal", async () => {
    const { service, fake } = setup();
    const done = service.call("d", call({ callId: "ask", approved: false, sessionGrant: undefined }));
    await tick(); await tick();
    const broker = fake.calls[0]!.environment.approvalBroker!;
    const request = { requestId: "r1" } as never;
    expect(await broker.requestApproval(request, new AbortController().signal)).toMatchObject({ kind: "deny", code: "user-denied" });
    fake.calls[0]!.finish("denied");
    await done;
    const granted = service.call("d", call({ callId: "grant", approved: true, sessionGrant: { suggestionId: "sg-1" } }));
    await tick(); await tick();
    expect(await fake.calls[1]!.environment.approvalBroker!.requestApproval(request, new AbortController().signal)).toMatchObject({ kind: "session", suggestionId: "sg-1" });
    fake.calls[1]!.finish();
    await granted;
    const once = service.call("d", call({ callId: "once" }));
    await tick(); await tick();
    expect(await fake.calls[2]!.environment.approvalBroker!.requestApproval(request, new AbortController().signal)).toMatchObject({ kind: "once" });
    fake.calls[2]!.finish();
    await once;
  });

  it("writes the call into a hidden hand session that follows the journal rules", async () => {
    const { service, fake, sessions } = setup();
    const a = service.call("d", call({ callId: "a" }));
    const b = service.call("d", call({ callId: "b", arguments: { command: "sleep 2" } }));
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
    const running = service.call("d", call());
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
      const running = service.call("d", call());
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
      const running = service.call("d", call());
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
  const request = call({ permissionMode: "full-access" });
  let mode: HandCallParams["permissionMode"] = "full-access";
  const allowed = () => mode;
  await service.evaluate("A", request, allowed);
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
