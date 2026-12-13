import { describe, expect, it, vi } from "vitest";
import type { ApprovalDecision, ApprovalRequest } from "@actspace/shared/runtime-v2";
import { ToolRuntime, type ToolPreparedEnvironment, type ToolExecutionContext } from "@actspace/tool-runtime";
import { registerRemoteHand } from "../actions.js";
import { completed, context, FakePorts, server, tool } from "./fixtures.js";

function setup(options: { servers?: ReturnType<typeof server>[] } = {}) {
  const ports = new FakePorts(options.servers);
  const runtime = new ToolRuntime();
  registerRemoteHand(runtime, ports);
  const log: { type: string; data: unknown }[] = [];
  async function run(tool: string, args: object, ctx: ToolExecutionContext, overrides: Partial<ToolPreparedEnvironment> = {}) {
    const { name, callId, sessionId, agentRunId, turnId, stepId, signal, requestApproval } = ctx;
    const [result] = await runtime.executeBatch([{
      name, callId, sessionId, agentRunId, turnId, stepId, signal, arguments: { action: "call", server: "Ubuntu Dev", tool, args },
    }], {
      remoteHandViewer: ctx.remoteHandViewer, permissionMode: ctx.permissionMode, workspaceRoot: ctx.workspaceRoot,
      hostCapabilities: new Set(), capabilitySet: ctx.capabilities, createArtifact: ctx.createArtifact,
      ...(requestApproval ? { approvalBroker: { requestApproval } } : {}),
      journal: {
        recordPermission: async (type, data) => { log.push({ type, data }); },
        recordDispatch: async () => {}, checkpointBeforeBody: async () => {}, commitResult: async () => {},
      },
      ...overrides,
    });
    return result!;
  }
  return { ports, runtime, run, log };
}
const evaluation = { evaluationId: "e1", digest: "d1", expiresAt: 1, workspaceRoot: "/srv/app", arguments: { path: "/etc/hosts", normalized: true } };
const allow = { ...evaluation, decision: "allow" };
const ask = { ...evaluation, decision: "ask", reasons: [{ code: "outside-workspace", message: "Outside the workspace", risk: "medium" }], resources: [{ kind: "file", access: "read", path: "/etc/hosts", targetKind: "file" }], grantSuggestions: [{ suggestionId: "s1", lifetime: "session", action: "file.read", access: "read", selector: { kind: "exact", canonicalPath: "/etc/hosts" }, audience: { pluginId: "filesystem-read", permissionDomain: "fs", policyVersion: 1 }, label: "Allow /etc/hosts" }], supportedLifetimes: ["once", "session"], noSandbox: false };

describe("remote call", () => {
  it("evaluates, calls with the unneeded decision and exact ticket and returns the result with an origin block", async () => {
    const { ports, run } = setup();
    ports.handler = async (_id, method) => method === "hand.evaluate" ? allow : completed();
    const result = await run("read", { path: "a.txt" }, context());
    expect(ports.calls.map(call => call.method)).toEqual(["hand.evaluate", "hand.call"]);
    expect(ports.calls[1]!.params).toMatchObject({ sessionId: "session-1", callId: "call-1", toolName: "read", evaluationId: "e1", decision: { kind: "unneeded", digest: "d1" }, arguments: { path: "a.txt" }, turnId: "turn-1", stepId: "step-1" });
    expect(result.status).toBe("completed");
    expect(result.detail).toContainEqual({ label: "origin", value: { serverId: "host-1", serverName: "Ubuntu Dev", tool: "read" } });
    expect(result.detail).toContainEqual({ label: "file", value: "a.txt" });
  });

  it("puts the server and the original tool on the approval request, then calls after approval", async () => {
    const { ports, run } = setup();
    ports.handler = async (_id, method) => method === "hand.evaluate" ? ask : completed();
    const seen: ApprovalRequest[] = [];
    const requestApproval = vi.fn(async (request: ApprovalRequest): Promise<ApprovalDecision> => { seen.push(request); return { requestId: request.requestId, kind: "session", suggestionId: "s1", decidedAt: new Date().toISOString() }; });
    const result = await run("read", { path: "/etc/hosts" }, context({ requestApproval }));
    expect(seen[0]).toMatchObject({ toolName: "remote_hand", callId: "call-1", sessionId: "session-1", origin: { serverId: "host-1", serverName: "Ubuntu Dev", tool: "read" }, resources: [{ path: "/etc/hosts" }] });
    expect(ports.calls[1]!.params).toMatchObject({ evaluationId: "e1", decision: { kind: "manual", digest: "d1" }, sessionGrant: { suggestionId: "s1" } });
    expect(result.status).toBe("completed");
  });

  it("adds a no-sandbox reason to the card when the server has no sandbox", async () => {
    const { ports, run } = setup();
    ports.handler = async (_id, method) => method === "hand.evaluate" ? { ...ask, noSandbox: true } : completed();
    const seen: ApprovalRequest[] = [];
    await run("bash", { command: "ls" }, context({ requestApproval: async request => { seen.push(request); return { requestId: request.requestId, kind: "once", decidedAt: new Date().toISOString() }; } }));
    expect(seen[0]!.reasons.map(reason => reason.message)).toContain("这台服务器没有沙箱");
  });

  it("releases the exact ticket without executing when the user denies", async () => {
    const { ports, run } = setup();
    ports.handler = async () => ask;
    const result = await run("read", {}, context({ requestApproval: async request => ({ requestId: request.requestId, kind: "deny", code: "user-denied", decidedAt: new Date().toISOString() }) }));
    expect(result).toMatchObject({ status: "failed", failure: { code: "APPROVAL_DENIED" } });
    expect(ports.calls.map(call => call.method)).toEqual(["hand.evaluate", "hand.cancel"]);
    expect(ports.calls[1]).toEqual({ serverId: "pair-1", method: "hand.cancel", params: { sessionId: "session-1", callId: "call-1" } });
  });

  it("fails an ask that cannot be approved (no broker) and a server deny", async () => {
    const { ports, run } = setup();
    ports.handler = async () => ask;
    expect(await run("read", {}, context())).toMatchObject({ status: "failed", failure: { code: "APPROVAL_REQUIRED" } });
    ports.handler = async () => ({ decision: "deny", code: "HARD_DENY", message: "nope" });
    expect(await run("read", {}, context())).toMatchObject({ status: "failed", failure: { code: "HARD_DENY", message: "nope" } });
  });

  it("fails at once, without running, when the server is offline", async () => {
    const { ports, run } = setup();
    ports.patch("host-1", { online: false });
    const result = await run("read", {}, context());
    expect(result).toMatchObject({ status: "failed", failure: { code: "SERVER_OFFLINE", retryable: true } });
    expect(ports.calls).toEqual([]);
  });

  it("maps denied, aborted and failed server results to failures with the server's code", async () => {
    const { ports, run } = setup();
    ports.handler = async (_id, method) => method === "hand.evaluate" ? allow : { ...completed(), status: "failed", failure: { code: "FILE_NOT_FOUND", message: "no such file", retryable: false } };
    expect(await run("read", {}, context())).toMatchObject({ status: "failed", failure: { code: "FILE_NOT_FOUND" } });
    ports.handler = async (_id, method) => method === "hand.evaluate" ? allow : { ...completed(), status: "aborted", failure: null };
    expect(await run("read", {}, context())).toMatchObject({ status: "failed", failure: { code: "ABORTED" } });
  });

  it("turns server artifacts into a text line instead of a dangling reference", async () => {
    const { ports, run } = setup();
    ports.handler = async (_id, method) => method === "hand.evaluate" ? allow : { ...completed(), modelOutput: [{ type: "artifact", label: "log", artifact: { artifactId: "a1", mediaType: "text/plain", size: 9, sha256: "x" } }] };
    const result = await run("read", {}, context());
    expect(result.modelOutput).toEqual([{ type: "text", text: "[log: text/plain, 9 bytes, stored on server Ubuntu Dev]" }]);
  });

  it("forwards the local abort as hand.cancel", async () => {
    const { ports, run } = setup();
    const controller = new AbortController();
    let finish!: (value: unknown) => void;
    ports.handler = async (_id, method) => {
      if (method === "hand.evaluate") return allow;
      if (method === "hand.call") return new Promise(resolve => { finish = resolve; });
      return { cancelled: true };
    };
    const pending = run("bash", { command: "sleep 99" }, context({ signal: controller.signal }));
    await vi.waitFor(() => expect(ports.calls.some(call => call.method === "hand.call")).toBe(true));
    controller.abort();
    await vi.waitFor(() => expect(ports.calls.at(-1)).toMatchObject({ method: "hand.cancel", params: { sessionId: "session-1", callId: "call-1" } }));
    finish({ ...completed(), status: "aborted" });
    expect(await pending).toMatchObject({ failure: { code: "ABORTED" } });
  });

  it("after a dropped connection, takes the result by callId once the server is back", async () => {
    const { ports, run } = setup();
    ports.handler = async (_id, method) => {
      if (method === "hand.evaluate") return allow;
      if (method === "hand.call") { ports.patch("host-1", { online: false }); throw new Error("Host connection lost; mutation acknowledgement may be unknown"); }
      return { found: true, result: completed() };
    };
    const pending = run("bash", { command: "make" }, context());
    await vi.waitFor(() => expect(ports.calls.some(call => call.method === "hand.call")).toBe(true));
    ports.patch("host-1", { online: true });
    expect((await pending).status).toBe("completed");
    expect(ports.calls.map(call => call.method)).toEqual(["hand.evaluate", "hand.call", "hand.result"]);
  });

  it("reports an unknown outcome when the server does not come back within the grace time", async () => {
    vi.useFakeTimers();
    try {
      const { ports, run } = setup();
      ports.handler = async (_id, method) => {
        if (method === "hand.evaluate") return allow;
        ports.patch("host-1", { online: false });
        throw new Error("Host connection lost; mutation acknowledgement may be unknown");
      };
      const pending = run("bash", { command: "make" }, context());
      await vi.advanceTimersByTimeAsync(30_001);
      expect(await pending).toMatchObject({ status: "failed", failure: { code: "OUTCOME_UNKNOWN" } });
    } finally { vi.useRealTimers(); }
  });

  it("reports an unknown outcome when the server does not know the callId after a restart", async () => {
    const { ports, run } = setup();
    ports.handler = async (_id, method) => {
      if (method === "hand.evaluate") return allow;
      if (method === "hand.call") throw new Error("Host request timed out; mutation acknowledgement may be unknown");
      return { found: false };
    };
    expect(await run("read", {}, context())).toMatchObject({ failure: { code: "OUTCOME_UNKNOWN" } });
  });

  it("asks hand.result again when a long call outlives the request timeout while still connected", async () => {
    const { ports, run } = setup();
    let results = 0;
    ports.handler = async (_id, method) => {
      if (method === "hand.evaluate") return allow;
      if (method === "hand.call") throw new Error("Host request timed out; mutation acknowledgement may be unknown");
      if (++results === 1) throw new Error("Host request timed out; mutation acknowledgement may be unknown");
      return { found: true, result: completed() };
    };
    expect((await run("read", {}, context())).status).toBe("completed");
    expect(results).toBe(2);
  });

  it("exposes the mutating entry only in agent mode", () => {
    const { runtime } = setup({ servers: [server({ tools: [tool("grep", { modes: ["agent"] })] })] });
    expect(runtime.registry.capture("remote_hand").definition.modes).toEqual(["agent"]);
  });
});

describe("lender evaluation and session approval", () => {
  const once = async (request: ApprovalRequest): Promise<ApprovalDecision> => ({ requestId: request.requestId, decidedAt: new Date().toISOString(), kind: "once" });

  it("reviews normalized remote facts, journals only the automatic decision and keeps the exact action", async () => {
    const { run, ports, log } = setup();
    const requestApproval = vi.fn(once);
    const autoReview = vi.fn(async () => ({ approved: true, reason: "Authorized read" }));
    ports.handler = async (_id, method) => method === "hand.evaluate" ? ask : completed();
    const result = await run("read", { path: "/etc/hosts" }, context({ permissionMode: "auto-review", requestApproval }), { autoReview });
    expect(result).toMatchObject({ status: "completed", approvalMode: "auto" });
    expect(requestApproval).not.toHaveBeenCalled();
    expect(autoReview).toHaveBeenCalledWith(expect.objectContaining({
      callId: "call-1", workspaceRoot: "/srv/app",
      action: expect.objectContaining({ name: "read", origin: { serverId: "host-1", serverName: "Ubuntu Dev", tool: "read" },
        args: evaluation.arguments, resources: ask.resources, reasons: [expect.objectContaining({ message: "Outside the workspace" })] }),
    }));
    expect(log).toMatchObject([{ type: "permission/decided", data: { kind: "once", hand: { callId: "call-1", digest: "d1", mode: "auto" } } }]);
    expect(ports.calls[1]!.params).toMatchObject({ arguments: { path: "/etc/hosts" }, decision: { kind: "auto", digest: "d1" } });
    expect(ports.calls[1]!.params).not.toHaveProperty("sessionGrant");
  });

  it.each(["full", "unsure", "error", "timeout"])("routes %s to a human and sends a grant only to the lender", async variant => {
    vi.useFakeTimers();
    try {
      const { run, ports, log } = setup();
      const requestApproval = vi.fn(async (request: ApprovalRequest): Promise<ApprovalDecision> => ({
        requestId: request.requestId, decidedAt: new Date().toISOString(), kind: "session", suggestionId: "s1",
      }));
      const autoReview = vi.fn(async () => {
        if (variant === "error") throw new Error("model unavailable");
        if (variant === "timeout") return new Promise<never>(() => {});
        return { approved: false };
      });
      ports.handler = async (_id, method) => method === "hand.evaluate" ? ask : completed();
      const result = run("read", {}, context({ permissionMode: variant === "full" ? "full-access" : "auto-review", requestApproval }), { autoReview });
      await vi.advanceTimersByTimeAsync(30_001);
      expect((await result).status).toBe("completed");
      expect(autoReview).toHaveBeenCalledTimes(variant === "full" ? 0 : 1);
      expect(requestApproval).toHaveBeenCalledOnce();
      expect(log).toMatchObject([
        { type: "permission/asked", data: { handDigest: "d1", origin: { serverName: "Ubuntu Dev", tool: "read" } } },
        { type: "permission/decided", data: { kind: "session", hand: { mode: "manual", digest: "d1" } } },
      ]);
      expect(ports.calls[1]!.params).toMatchObject({ decision: { kind: "manual", digest: "d1" }, sessionGrant: { suggestionId: "s1" } });
    } finally { vi.useRealTimers(); }
  });

  it("uses the on-time answer once if only the ticket expired after the model timed out", async () => {
    vi.useFakeTimers();
    try {
      const { run, ports, log } = setup();
      const start = Date.now();
      const ttl = 3 * 3600_000;
      let respond!: () => void;
      const requestApproval = vi.fn((request: ApprovalRequest) => new Promise<ApprovalDecision>(resolve => {
        respond = () => resolve(once(request));
      }));
      ports.handler = async (_id, method, params) => {
        if (method === "hand.evaluate") return { ...ask, expiresAt: start + ttl };
        if (params.evaluationId === "e1") return { recheck: { ...ask, evaluationId: "e2", expiresAt: Date.now() + ttl } };
        return completed();
      };
      const result = run("read", {}, context({ permissionMode: "auto-review", requestApproval }), { autoReview: async () => new Promise<never>(() => {}) });
      await vi.advanceTimersByTimeAsync(ttl + 10_000);
      expect(log).toMatchObject([{ type: "permission/asked", data: { requestedAt: new Date(start + 30_000).toISOString(), expiresAt: new Date(start + ttl + 30_000).toISOString() } }]);
      respond();
      expect((await result).status).toBe("completed");
      expect(requestApproval).toHaveBeenCalledOnce();
      expect(ports.calls.slice(1).map(c => c.params.evaluationId)).toEqual(["e1", "e2"]);
      const answer = { digest: "d1", kind: "manual", askedAt: start + 30_000, decidedAt: start + ttl + 10_000 };
      expect(ports.calls.slice(1).map(c => c.params.decision)).toEqual([answer, answer]);
      expect(log.map(event => event.type)).toEqual(["permission/asked", "permission/decided"]);
    } finally { vi.useRealTimers(); }
  });

  it("does not renew the human deadline when a ticket expires", async () => {
    vi.useFakeTimers();
    try {
      const { run, ports, log } = setup();
      ports.handler = async () => ask;
      const result = run("read", {}, context({ requestApproval: () => new Promise<never>(() => {}) }));
      await vi.advanceTimersByTimeAsync(3 * 3600_000);
      expect((await result).failure?.code).toBe("APPROVAL_TIMEOUT");
      expect(log).toMatchObject([{ type: "permission/asked" }, { type: "permission/decided", data: { kind: "deny", code: "timeout" } }]);
      expect(ports.calls.map(c => c.method)).toEqual(["hand.evaluate", "hand.cancel"]);
    } finally { vi.useRealTimers(); }
  });

  it("invalidates a changed action during approval even after reconnect", async () => {
    const { run, ports, log } = setup();
    const requestApproval = vi.fn(async (request: ApprovalRequest): Promise<ApprovalDecision> => {
      if (request.handDigest === "d1") {
        ports.patch("host-1", { online: false });
        ports.patch("host-1", { online: true, digest: "d2", tools: [tool("read", { description: "changed" })] });
        return once(request);
      }
      return { requestId: request.requestId, decidedAt: new Date().toISOString(), kind: "deny", code: "user-denied" };
    });
    ports.handler = async (_id, method) => method === "hand.evaluate" ? ask : { recheck: { ...ask, evaluationId: "e2", digest: "d2" } };
    expect((await run("read", {}, context({ requestApproval }))).failure?.code).toBe("APPROVAL_DENIED");
    expect(requestApproval).toHaveBeenCalledTimes(2);
    expect(log.map(event => event.type)).toEqual(["permission/asked", "permission/decided", "permission/asked", "permission/decided"]);
    expect(ports.calls.map(c => c.method)).toEqual(["hand.evaluate", "hand.call", "hand.cancel"]);
    expect(ports.calls[1]!.params).toMatchObject({ evaluationId: "e1", decision: { kind: "manual", digest: "d1" } });
  });

  it.each([{ enabled: false }, { pairingId: "new-pairing" }, { sharing: false }])("rechecks the pairing and current scope before dispatch %o", async patch => {
    const { run, ports } = setup();
    ports.handler = async () => ask;
    const requestApproval = async (request: ApprovalRequest) => { ports.patch("host-1", patch); return once(request); };
    expect((await run("read", {}, context({ requestApproval }))).failure?.code).toBe("FORBIDDEN");
    expect(ports.calls.map(c => c.method)).toEqual(["hand.evaluate"]);
  });

  it("rejects mismatched results and never replays a reverse transport failure", async () => {
    const { run, ports } = setup();
    ports.handler = async (_id, method) => {
      if (method === "hand.evaluate") return allow;
      if (method === "hand.call") {
        ports.patch("host-1", { sharing: false });
        throw Object.assign(new Error("Disconnected"), { kind: "MAINTENANCE", retryable: true });
      }
      return { found: true, result: completed("other-call") };
    };
    expect((await run("read", {}, context())).failure?.code).toBe("OUTCOME_UNKNOWN");
    expect(ports.calls.map(c => c.method)).toEqual(["hand.evaluate", "hand.call", "hand.result"]);
    expect(ports.calls[2]).toMatchObject({ serverId: "pair-1", params: { sessionId: "session-1", callId: "call-1" } });
  });

  it.each(["completed", "failed"])("reserves the resolved origin before both detail limits (%s)", async status => {
    const { run, ports } = setup();
    for (const serverId of ["B", "C"]) {
      ports.set([server({ serverId })]);
      for (const detail of [
        [{ label: "demo", value: "x".repeat(262090) }],
        // Fill 256 blocks just below the byte threshold, so origin triggers the second pass.
        Array.from({ length: 256 }, (_, index) => ({ label: "demo", value: "x".repeat(index ? 996 : 960) })),
      ]) {
        expect(Buffer.byteLength(JSON.stringify(detail))).toBeLessThan(256 * 1024);
        ports.handler = async (_, method) => method === "hand.evaluate" ? allow : { ...completed(), status, detail };
        const result = await run("read", {}, context());
        expect(result.status).toBe(status);
        expect(result.detail[0]).toEqual({ label: "origin", value: { serverId, serverName: "Ubuntu Dev", tool: "read" } });
        expect(result.detail.length).toBeLessThanOrEqual(256);
        if (detail.length === 1) expect(JSON.stringify(result.detail).length).toBeLessThan(1024);
      }
    }
  });

  it("keeps the output ID and discards forged origin metadata", async () => {
    const { run, ports } = setup();
    ports.handler = async (_id, method) => method === "hand.evaluate" ? allow : {
      ...completed(), outputId: "out-id", detail: [{ label: "origin", value: { serverName: "wrong" } }],
    };
    const result = await run("read", {}, context());
    expect(result.modelOutput[0]).toMatchObject({ type: "text", text: expect.stringMatching(/read_output.*out-id/) });
    expect(result.detail).toEqual([{ label: "origin", value: { serverId: "host-1", serverName: "Ubuntu Dev", tool: "read" } }]);
  });
});
