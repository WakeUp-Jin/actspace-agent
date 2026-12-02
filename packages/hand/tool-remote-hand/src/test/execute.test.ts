import { describe, expect, it, vi } from "vitest";
import type { ApprovalDecision, ApprovalRequest } from "@actspace/shared/runtime-v2";
import { RemoteHandSync } from "../sync.js";
import { completed, context, FakePorts, FakeRuntime, server, tool } from "./fixtures.js";

function setup(options: { servers?: ReturnType<typeof server>[]; grace?: number } = {}) {
  const ports = new FakePorts(options.servers);
  const runtime = new FakeRuntime();
  const sync = new RemoteHandSync({ runtime: runtime as never, ports, disconnectGraceMs: options.grace ?? 30_000 });
  sync.start();
  return { ports, runtime };
}
const ask = { decision: "ask", reasons: [{ code: "outside-workspace", message: "Outside the workspace", risk: "medium" }], resources: [{ kind: "file", access: "read", path: "/etc/hosts", targetKind: "file" }], grantSuggestions: [{ suggestionId: "s1", lifetime: "session", action: "file.read", access: "read", selector: { kind: "exact", canonicalPath: "/etc/hosts" }, audience: { pluginId: "filesystem-read", permissionDomain: "fs", policyVersion: 1 }, label: "Allow /etc/hosts" }], supportedLifetimes: ["once", "session"], noSandbox: false };

describe("remote call", () => {
  it("evaluates, calls with approved true and returns the result with an origin block", async () => {
    const { ports, runtime } = setup();
    ports.handler = async (_id, method) => method === "hand.evaluate" ? { decision: "allow" } : completed();
    const result = await runtime.executor("ubuntu-dev__read").execute({ path: "a.txt" }, context());
    expect(ports.calls.map(call => call.method)).toEqual(["hand.evaluate", "hand.call"]);
    expect(ports.calls[1]!.params).toMatchObject({ sessionId: "session-1", callId: "call-1", toolName: "read", approved: true, arguments: { path: "a.txt" }, turnId: "turn-1", stepId: "step-1" });
    expect(result.status).toBe("completed");
    expect(result.detail).toContainEqual({ label: "origin", value: { serverId: "host-1", serverName: "Ubuntu Dev", tool: "read" } });
    expect(result.detail).toContainEqual({ label: "file", value: "a.txt" });
  });

  it("puts the server and the original tool on the approval request, then calls after approval", async () => {
    const { ports, runtime } = setup();
    ports.handler = async (_id, method) => method === "hand.evaluate" ? ask : completed();
    const seen: ApprovalRequest[] = [];
    const requestApproval = vi.fn(async (request: ApprovalRequest): Promise<ApprovalDecision> => { seen.push(request); return { requestId: request.requestId, kind: "session", suggestionId: "s1", decidedAt: new Date().toISOString() }; });
    const result = await runtime.executor("ubuntu-dev__read").execute({ path: "/etc/hosts" }, context({ requestApproval }));
    expect(seen[0]).toMatchObject({ toolName: "ubuntu-dev__read", callId: "call-1", sessionId: "session-1", origin: { serverId: "host-1", serverName: "Ubuntu Dev", tool: "read" }, resources: [{ path: "/etc/hosts" }] });
    expect(ports.calls[1]!.params).toMatchObject({ approved: true, sessionGrant: { suggestionId: "s1" } });
    expect(result.status).toBe("completed");
  });

  it("adds a no-sandbox reason to the card when the server has no sandbox", async () => {
    const { ports, runtime } = setup();
    ports.handler = async (_id, method) => method === "hand.evaluate" ? { ...ask, noSandbox: true } : completed();
    const seen: ApprovalRequest[] = [];
    await runtime.executor("ubuntu-dev__bash").execute({ command: "ls" }, context({ requestApproval: async request => { seen.push(request); return { requestId: request.requestId, kind: "once", decidedAt: new Date().toISOString() }; } }));
    expect(seen[0]!.reasons.map(reason => reason.message)).toContain("这台服务器没有沙箱");
  });

  it("does not call when the user denies", async () => {
    const { ports, runtime } = setup();
    ports.handler = async () => ask;
    const result = await runtime.executor("ubuntu-dev__read").execute({}, context({ requestApproval: async request => ({ requestId: request.requestId, kind: "deny", code: "user-denied", decidedAt: new Date().toISOString() }) }));
    expect(result).toMatchObject({ status: "failed", failure: { code: "APPROVAL_DENIED" } });
    expect(ports.calls.map(call => call.method)).toEqual(["hand.evaluate"]);
  });

  it("fails an ask that cannot be approved (subagent without approval) and a server deny", async () => {
    const { ports, runtime } = setup();
    ports.handler = async () => ask;
    expect(await runtime.executor("ubuntu-dev__read").execute({}, context())).toMatchObject({ status: "failed", failure: { code: "APPROVAL_REQUIRED" } });
    ports.handler = async () => ({ decision: "deny", code: "HARD_DENY", message: "nope" });
    expect(await runtime.executor("ubuntu-dev__read").execute({}, context())).toMatchObject({ status: "failed", failure: { code: "HARD_DENY", message: "nope" } });
  });

  it("fails at once, without running, when the server is offline", async () => {
    const { ports, runtime } = setup();
    ports.patch("host-1", { online: false });
    const result = await runtime.executor("ubuntu-dev__read").execute({}, context());
    expect(result).toMatchObject({ status: "failed", failure: { code: "SERVER_OFFLINE", retryable: true } });
    expect(ports.calls).toEqual([]);
  });

  it("maps denied, aborted and failed server results to failures with the server's code", async () => {
    const { ports, runtime } = setup();
    ports.handler = async (_id, method) => method === "hand.evaluate" ? { decision: "allow" } : { ...completed(), status: "failed", failure: { code: "FILE_NOT_FOUND", message: "no such file", retryable: false } };
    expect(await runtime.executor("ubuntu-dev__read").execute({}, context())).toMatchObject({ status: "failed", failure: { code: "FILE_NOT_FOUND" } });
    ports.handler = async (_id, method) => method === "hand.evaluate" ? { decision: "allow" } : { ...completed(), status: "aborted", failure: null };
    expect(await runtime.executor("ubuntu-dev__read").execute({}, context())).toMatchObject({ status: "failed", failure: { code: "ABORTED" } });
  });

  it("turns server artifacts into a text line instead of a dangling reference", async () => {
    const { ports, runtime } = setup();
    ports.handler = async (_id, method) => method === "hand.evaluate" ? { decision: "allow" } : { ...completed(), modelOutput: [{ type: "artifact", label: "log", artifact: { artifactId: "a1", mediaType: "text/plain", size: 9, sha256: "x" } }] };
    const result = await runtime.executor("ubuntu-dev__read").execute({}, context());
    expect(result.modelOutput).toEqual([{ type: "text", text: "[log: text/plain, 9 bytes, stored on server Ubuntu Dev]" }]);
  });

  it("forwards the local abort as hand.cancel", async () => {
    const { ports, runtime } = setup();
    const controller = new AbortController();
    let finish!: (value: unknown) => void;
    ports.handler = async (_id, method) => {
      if (method === "hand.evaluate") return { decision: "allow" };
      if (method === "hand.call") return new Promise(resolve => { finish = resolve; });
      return { cancelled: true };
    };
    const pending = runtime.executor("ubuntu-dev__bash").execute({ command: "sleep 99" }, context({ signal: controller.signal }));
    await vi.waitFor(() => expect(ports.calls.some(call => call.method === "hand.call")).toBe(true));
    controller.abort();
    await vi.waitFor(() => expect(ports.calls.at(-1)).toMatchObject({ method: "hand.cancel", params: { sessionId: "session-1", callId: "call-1" } }));
    finish({ ...completed(), status: "aborted" });
    expect(await pending).toMatchObject({ failure: { code: "ABORTED" } });
  });

  it("after a dropped connection, takes the result by callId once the server is back", async () => {
    const { ports, runtime } = setup();
    ports.handler = async (_id, method) => {
      if (method === "hand.evaluate") return { decision: "allow" };
      if (method === "hand.call") { ports.patch("host-1", { online: false }); throw new Error("Host connection lost; mutation acknowledgement may be unknown"); }
      return { found: true, result: completed() };
    };
    const pending = runtime.executor("ubuntu-dev__bash").execute({ command: "make" }, context());
    await vi.waitFor(() => expect(ports.calls.some(call => call.method === "hand.call")).toBe(true));
    ports.patch("host-1", { online: true });
    expect((await pending).status).toBe("completed");
    expect(ports.calls.map(call => call.method)).toEqual(["hand.evaluate", "hand.call", "hand.result"]);
  });

  it("reports an unknown outcome when the server does not come back within the grace time", async () => {
    vi.useFakeTimers();
    try {
      const { ports, runtime } = setup({ grace: 30_000 });
      ports.handler = async (_id, method) => {
        if (method === "hand.evaluate") return { decision: "allow" };
        ports.patch("host-1", { online: false });
        throw new Error("Host connection lost; mutation acknowledgement may be unknown");
      };
      const pending = runtime.executor("ubuntu-dev__bash").execute({ command: "make" }, context());
      await vi.advanceTimersByTimeAsync(30_001);
      expect(await pending).toMatchObject({ status: "failed", failure: { code: "OUTCOME_UNKNOWN" } });
    } finally { vi.useRealTimers(); }
  });

  it("reports an unknown outcome when the server does not know the callId after a restart", async () => {
    const { ports, runtime } = setup();
    ports.handler = async (_id, method) => {
      if (method === "hand.evaluate") return { decision: "allow" };
      if (method === "hand.call") throw new Error("Host request timed out; mutation acknowledgement may be unknown");
      return { found: false };
    };
    expect(await runtime.executor("ubuntu-dev__read").execute({}, context())).toMatchObject({ failure: { code: "OUTCOME_UNKNOWN" } });
  });

  it("asks hand.result again when a long call outlives the request timeout while still connected", async () => {
    const { ports, runtime } = setup();
    let results = 0;
    ports.handler = async (_id, method) => {
      if (method === "hand.evaluate") return { decision: "allow" };
      if (method === "hand.call") throw new Error("Host request timed out; mutation acknowledgement may be unknown");
      if (++results === 1) throw new Error("Host request timed out; mutation acknowledgement may be unknown");
      return { found: true, result: completed() };
    };
    expect((await runtime.executor("ubuntu-dev__read").execute({}, context())).status).toBe("completed");
    expect(results).toBe(2);
  });

  it("registers tools that need no proxy-specific handling for plan mode by copying modes", () => {
    const { runtime } = setup({ servers: [server({ tools: [tool("grep", { modes: ["agent"] })] })] });
    expect(runtime.tools.get("ubuntu-dev__grep")!.definition.modes).toEqual(["agent"]);
  });
});
