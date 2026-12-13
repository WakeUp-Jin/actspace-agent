import { expect, it, vi } from "vitest";
import { RUNTIME_FIXED_RENDERER_CHANNELS as C } from "@actspace/shared/runtime-v2";
import { encodeSessionLocator } from "@actspace/shared/session-locator";
import { Approvals } from "../remote-hosts/approvals";
import { DesktopRpc } from "../service";
import { Observations } from "../remote-hosts/observations";
import type { PendingApprovalInfo } from "@actspace/shared";

// 15 T10：远端审批带 hostId，按 hostId 路由；id 格式不变，已有的待审批项照常可用。

vi.mock("electron", () => ({}));

const request = (hostId: string) => ({
  requestId: "r1", sessionId: "s1", agentRunId: "run", callId: "call", toolName: "bash", resources: [{ kind: "process", access: "execute", commandDigest: "digest", cwd: "/srv/work", dynamic: false, noSandbox: true }], reasons: [{ code: "TOOL_APPROVAL_REQUIRED", message: "needs approval", risk: "high" }],
  requestedAt: "2026-10-06T00:00:00Z", expiresAt: "2026-10-06T01:00:00Z", grantSuggestions: [], supportedLifetimes: [], hostId,
});

const args = { command: "touch /tmp/f4-approval && ls -l /tmp/f4-approval", intent: "创建审批基线标记文件", justification: "写入工作区外，等待审批", sandbox_permissions: "require_escalated" };
const detail = () => ({ snapshot: { sessionId: "s1", workspaceRoot: "/srv/work", tools: [] }, journal: [{ type: "tool/call", data: { callId: "call", name: "bash", args } }] });

async function adapterWith(hostIds: string[], window?: unknown) {
  const call = vi.fn(async (hostId: string, method: string, _params: Record<string, unknown>): Promise<unknown> => method === "approvals.list" ? [request(hostId)] : method === "sessions.tool" ? detail() : null);
  const send = (channel, value) => window?.webContents.send(channel, value);
  const rpc = { request: (method, params, hostId) => {
    if (method === "hosts.list") return Promise.resolve(hostIds.map(hostId => ({ hostId, state: "connected" })));
    if (method === "approvals.list" && !hostId) return Promise.resolve([]);
    return call(hostId, method, params);
  }, release: async () => {}, disconnected: vi.fn() };
  const adapter = new Approvals(rpc, send);
  const observations = new Observations(rpc, { send, approvals: (host, event) => adapter.publish(host, event), invalidate: () => {} });
  return { adapter, call, observations, emit: (hostId, event) => adapter.publish(hostId, { ...event.value, sessionId: "s1" }) };
}

it("lists pending remote approvals with their Host, including a hostId that contains ':'", async () => {
  const { adapter } = await adapterWith(["plain", "h:with:colons"]);
  const pending = await adapter.list() as { requestId: string; hostId?: string }[];
  expect(pending.map((item) => item.hostId)).toEqual(["plain", "h:with:colons"]);
  expect(pending[1].requestId).toBe("remote-approval:h:with:colons:r1");
  adapter.clear();
});

it("lists a visiting member approval directly from the executing service", async () => {
  const { adapter, call } = await adapterWith(["h1"]);
  call.mockImplementation(async (_hostId, method) => method === "approvals.list" ? [{ ...request("h1"), requestId: "member", sessionId: "member-session" }, request("h1")] : {});
  const pending = await adapter.list() as { requestId: string }[];
  expect(pending.map(item => item.requestId)).toEqual(["remote-approval:h1:member", "remote-approval:h1:r1"]);
  adapter.clear();
});

it("routes an approval decision by hostId, even when the hostId contains ':'", async () => {
  const hostId = "h:with:colons";
  const { adapter, call } = await adapterWith([hostId]);
  const sessionId = encodeSessionLocator({ hostId, sessionId: "s1" });
  const [pending] = await adapter.list(sessionId) as { requestId: string; hostId?: string }[];
  expect(pending.hostId).toBe(hostId);
  await expect(adapter.decide({ requestId: pending.requestId, hostId, decision: "once" })).resolves.toEqual({ ok: true });
  expect(call).toHaveBeenCalledWith(hostId, "approvals.decide", expect.objectContaining({ requestId: "r1", kind: "once", sessionId: "s1" }));
  adapter.clear();
});

it("returns the execution service's effective permission when the requested mode exceeds its ceiling", async () => {
  const { adapter, call } = await adapterWith(["h"]);
  const [pending] = await adapter.list();
  const receipt = { approvalId: "r1", version: 2, permissionMode: "default", decision: "full-access" };
  call.mockResolvedValueOnce(receipt);
  expect(await adapter.decide({ hostId: "h", requestId: pending.requestId, decision: "full-access" })).toEqual({ ok: true, receipt });
  expect(call).toHaveBeenLastCalledWith("h", "approvals.decide", { sessionId: "s1", requestId: "r1", kind: "full-access" });
});

it("refuses an approval decision sent to the wrong Host", async () => {
  const { adapter, call } = await adapterWith(["a", "b"]);
  const [pending] = await adapter.list(encodeSessionLocator({ hostId: "a", sessionId: "s1" })) as { requestId: string }[];
  await expect(adapter.decide({ requestId: pending.requestId, hostId: "b", decision: "once" })).rejects.toThrow("来源不符");
  expect(call).not.toHaveBeenCalledWith(expect.anything(), "approvals.decide", expect.anything());
  adapter.clear();
});

it("puts the Host on approval stream events", async () => {
  const sent: { channel: string; value: Record<string, unknown> }[] = [];
  const window = { isDestroyed: () => false, webContents: { send: (channel: string, value: Record<string, unknown>) => sent.push({ channel, value }) } };
  const { adapter, emit } = await adapterWith(["h:x"], window);
  emit("h:x", { epoch: "e", subscriptionId: "sub", cursor: 1, value: { kind: "approvals", requests: [request("h:x")] } });
  emit("h:x", { epoch: "e", subscriptionId: "sub", cursor: 2, value: { kind: "approvals", requests: [], settled: { request: request("h:x"), decision: { kind: "once" } } } });
  const events = sent.filter((item) => item.channel === C.agentStream).map((item) => item.value);
  expect(events.find((event) => event.type === "tool_approval_required")).toMatchObject({ hostId: "h:x", requestId: "remote-approval:h:x:r1", reason: "needs approval" });
  expect(events.find((event) => event.type === "tool_approval_resolved")).toMatchObject({ hostId: "h:x", requestId: "remote-approval:h:x:r1" });
  adapter.clear();
});

it("recovers a pending Bash call from durable arguments on reconnect and on a fresh desktop", async () => {
  const hostId = "h", ref = { hostId, sessionId: "s1" }, sessionId = encodeSessionLocator(ref);
  const sent: { channel: string; value: Record<string, unknown> }[] = [];
  const window = { isDestroyed: () => false, webContents: { send: (channel: string, value: Record<string, unknown>) => sent.push({ channel, value }) } };
  const f = await adapterWith([hostId], window);
  f.call.mockImplementation(async (_host, method) => {
    if (method === "sessions.observe") return { subscriptionId: "sub", cursor: 10, snapshot: { observation: { sessionId: "s1", snapshot: { messages: [] } }, tasks: { runs: [{ runId: "run", state: "running" }] }, approvals: [request(hostId)], output: null } };
    if (method === "sessions.tool") return detail();
    if (method === "approvals.list") return [request(hostId)];
    if (method === "approvals.decide") return null;
    return { ok: true };
  });
  f.observations.online("epoch1");
  f.observations.activate(sessionId);
  await vi.waitFor(() => expect(sent.filter(item => item.value.type === "agent_run_started")).toHaveLength(1));
  f.observations.offline();
  f.observations.online("epoch2");
  await vi.waitFor(() => expect(sent.filter(item => item.value.type === "agent_run_started")).toHaveLength(2));
  f.observations.offline();
  const [pending] = await f.adapter.list(sessionId) as PendingApprovalInfo[];
  expect(pending).toMatchObject({ reason: "needs approval", command: args.command, recovery: { toolCallId: "call", preview: { kind: "bash", command: args.command, intent: args.intent, justification: args.justification, sandboxed: false } } });
  expect(f.call).toHaveBeenCalledWith(hostId, "sessions.tool", { sessionId: "s1", callId: "call" });
  await expect(f.adapter.decide({ requestId: pending.requestId, hostId, decision: "once" })).resolves.toEqual({ ok: true });
  f.adapter.clear();

  // F5: no renderer or adapter state survives reopening the desktop.
  const cold = await adapterWith([hostId]);
  const [restored] = await cold.adapter.list(sessionId) as PendingApprovalInfo[];
  expect(restored.recovery?.preview).toMatchObject({ command: args.command, intent: args.intent, justification: args.justification });
  await expect(cold.adapter.decide({ requestId: restored.requestId, hostId, decision: "deny" })).resolves.toEqual({ ok: true });
  cold.adapter.clear();
});

it("uses structured reason messages in the global pending list", async () => {
  const { adapter } = await adapterWith(["h"]);
  const [pending] = await adapter.list() as PendingApprovalInfo[];
  expect(pending.reason).toBe("needs approval");
  adapter.clear();
});

for (const unavailable of ["failed read", "missing call"] as const) {
  it(`recovers other pending calls when one detail has a ${unavailable}`, async () => {
    const { adapter, call } = await adapterWith(["h"]);
    const broken = { ...request("h"), requestId: "missing-detail", callId: "missing-call" };
    call.mockImplementation(async (hostId, method, params) => {
      if (method === "approvals.list") return [broken, request(hostId)];
      if (method === "sessions.tool" && params.callId === broken.callId) {
        if (unavailable === "failed read") throw new Error("Tool detail unavailable");
        return { ...detail(), journal: [] };
      }
      return method === "sessions.tool" ? detail() : null;
    });
    const pending = await adapter.list(encodeSessionLocator({ hostId: "h", sessionId: "s1" })) as PendingApprovalInfo[];
    expect(pending).toHaveLength(2);
    expect(pending[0]).toMatchObject({ requestId: "remote-approval:h:missing-detail", summary: "在 /srv/work 运行命令", reason: "needs approval", recovery: { toolCallId: "missing-call", preview: { kind: "bash", command: "", sandboxed: false } } });
    expect(pending[1]).toMatchObject({ requestId: "remote-approval:h:r1", command: args.command, recovery: { preview: { command: args.command, intent: args.intent, justification: args.justification } } });
    await expect(adapter.decide({ requestId: pending[0]!.requestId, hostId: "h", decision: "deny" })).resolves.toEqual({ ok: true });
    await expect(adapter.decide({ requestId: pending[1]!.requestId, hostId: "h", decision: "once" })).resolves.toEqual({ ok: true });
    expect(call).toHaveBeenCalledWith("h", "approvals.decide", { sessionId: "s1", requestId: "missing-detail", kind: "deny" });
    expect(call).toHaveBeenCalledWith("h", "approvals.decide", { sessionId: "s1", requestId: "r1", kind: "once" });
    adapter.clear();
  });
}

it.each([
  { kind: "local", owner: "", toolName: "bash" },
  { kind: "member", owner: "ev", toolName: "bash" },
  { kind: "borrowed", owner: "", toolName: "remote_hand" },
])("routes restored $kind approvals to their owner", async ({ owner, toolName }) => {
  const pending = { ...request(owner), toolName, ...(toolName === "remote_hand"
    ? { origin: { serverId: "ev", serverName: "EV", tool: "bash" } } : {}) };
  for (const selected of ["", "ev", "other"]) {
    const rpc = vi.fn().mockResolvedValueOnce([pending]).mockResolvedValue(null);
    const approvals = new Approvals(new DesktopRpc({ call: rpc }), vi.fn());
    const [item] = await approvals.list(owner ? encodeSessionLocator({ hostId: owner, sessionId: "s1" }) : "s1");
    expect(item.hostId ?? "").toBe(owner);
    if (selected !== owner) {
      await expect(approvals.decide({ requestId: item.requestId, hostId: selected || undefined, decision: "deny" }))
        .rejects.toThrow("来源不符");
      expect(rpc.mock.calls.some(([method]) => method === "approvals.decide")).toBe(false);
    }
    await approvals.decide({ requestId: item.requestId, hostId: item.hostId, decision: "deny" });
    expect(rpc.mock.calls.filter(([method]) => method === "approvals.decide")).toEqual([
      ["approvals.decide", { requestId: "r1", sessionId: "s1", kind: "deny" }, ...(owner ? [owner] : [])],
    ]);
  }
});
