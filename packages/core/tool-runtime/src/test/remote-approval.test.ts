import { describe, expect, it, vi } from "vitest";
import { ToolRuntime } from "../runtime.js";
import type { HandApproval, HandReview } from "../executor.js";
import type { ToolPreparedEnvironment } from "../prepared-execution.js";

const origin = { serverId: "server-1", serverName: "EV2", tool: "bash" };
const evaluation: HandReview["evaluation"] = {
  evaluationId: "ticket", digest: "digest", decision: "ask", workspaceRoot: "/remote", arguments: { command: "pwd", intent: "verify [REDACTED]" },
  reasons: [{ code: "process", risk: "medium", message: "Remote reason" }], noSandbox: false, resources: [],
  supportedLifetimes: ["once"], grantSuggestions: [], expiresAt: 1,
};

async function review(environment: Partial<ToolPreparedEnvironment>) {
  const runtime = new ToolRuntime();
  let answer: HandApproval | undefined;
  const log: unknown[] = [];
  runtime.register({
    definition: {
      name: "remote_hand", abiVersion: 2, pluginId: "actspace.tool-remote-hand", definitionVersion: 1, resultSchemaVersion: 1,
      description: "Remote tool", inputSchema: { type: "object" }, modes: ["agent"], concurrency: "exclusive", effects: [], sensitiveArgumentPaths: ["/args"],
    },
    executor: { execute: async (_, context) => {
      answer = await context.reviewHand!({ origin, evaluation, mode: context.permissionMode! });
      return { status: "completed", summary: "reviewed", modelOutput: [] };
    } },
  });
  await runtime.executeBatch([{
    callId: "call", name: "remote_hand", arguments: {}, sessionId: "session", agentRunId: "run", turnId: "turn", stepId: "step",
  }], {
    workspaceRoot: "/local", hostCapabilities: new Set(), remoteHandViewer: () => ({ kind: "ordinary" }),
    capabilitySet: { ids: [], has: () => false, get: () => { throw new Error("none"); } },
    createArtifact: async () => { throw new Error("unused"); },
    journal: {
      recordDispatch: async () => {}, checkpointBeforeBody: async () => {}, commitResult: async () => {},
      recordPermission: async (type, data) => { log.push({ type, data }); },
    },
    ...environment,
  });
  return { answer, log };
}

describe("reviewing a lender's action", () => {
  it("with full access still rejects a late answer at the three-hour boundary and never asks the model", async () => {
    const autoReview = vi.fn(async () => ({ approved: true }));
    const { answer, log } = await review({
      permissionMode: "full-access", autoReview,
      approvalBroker: { requestApproval: async request => ({ requestId: request.requestId, decidedAt: request.expiresAt, kind: "once" }) },
    });
    expect(autoReview).not.toHaveBeenCalled();
    expect(answer).toMatchObject({ code: "APPROVAL_TIMEOUT" });
    expect(log).toMatchObject([
      { type: "permission/asked", data: { callId: "call", handDigest: "digest", origin } },
      { type: "permission/decided", data: { kind: "deny", code: "timeout" } },
    ]);
  });

  it("rejects a stale request and does not install a grant from the lender", async () => {
    const { answer, log } = await review({
      approvalBroker: { requestApproval: async request => ({ requestId: "another", decidedAt: request.requestedAt, kind: "once" }) },
    });
    expect(answer).toMatchObject({ code: "APPROVAL_STALE" });
    expect(log).toMatchObject([{ type: "permission/asked" }, { type: "permission/decided", data: { kind: "deny", code: "invalid-decision" } }]);
  });

  it("records exactly one human decision after an uncertain review of the inner tool", async () => {
    const autoReview = vi.fn(async () => ({ approved: false }));
    const { answer, log } = await review({
      permissionMode: "auto-review", autoReview,
      approvalBroker: { requestApproval: async request => {
        expect(request).toMatchObject({ toolName: "remote_hand", origin, handCommand: "pwd", handIntent: "verify [REDACTED]" });
        return { requestId: request.requestId, decidedAt: request.requestedAt, kind: "once" };
      } },
    });
    expect(JSON.stringify(log)).not.toMatch(/handCommand|handIntent|verify/);
    expect(JSON.stringify(log)).not.toContain("pwd");
    expect(autoReview).toHaveBeenCalledWith(expect.objectContaining({
      workspaceRoot: "/remote", action: expect.objectContaining({ name: "bash", origin, args: { command: "pwd", intent: "verify [REDACTED]" } }),
    }));
    expect(answer).toMatchObject({ decision: { kind: "manual", digest: "digest" } });
    expect(log).toMatchObject([{ type: "permission/asked" }, { type: "permission/decided", data: { kind: "once", hand: { origin } } }]);
  });
});
