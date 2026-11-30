import { describe, expect, it } from "vitest";
import type { ApprovalDecision, ApprovalRequest, PluginEditReview } from "@actspace/shared/runtime-v2";
import { EvolutionApproval } from "./evolution-approval.js";
import type { ToolExecutionContext } from "@actspace/tool-runtime";
describe("authorize", () => {
  const request = { activationId: "change", candidateId: "candidate", harnessId: "main", executionDigest: "digest", expectedRevision: 1 };
  it("hands a selection to the Host's authorizer, and refuses when the Host has none", async () => {
    const sessions = {} as never;
    expect(await new EvolutionApproval({ toolEnvironment: {} } as never, sessions).authorize(request, { approved: true })).toBeNull();
    const seen: unknown[] = [];
    const host = { toolEnvironment: {}, authorizeHarness: async (asked: unknown, context: unknown) => { seen.push(asked, context); return { ...request, actor: "Host/user", decisionId: "d", expiresAt: 1 }; } };
    expect(await new EvolutionApproval(host as never, sessions).authorize(request, "ctx")).toMatchObject({ decisionId: "d" });
    expect(seen).toEqual([request, "ctx"]);
  });
});

describe("requestPluginEdit", () => {
  const review: PluginEditReview = { kind: "plugin-edit", edit: "weather", purpose: "加一个查天气的工具", summary: ["新增插件包 weather"], effective: "next-step", hostCapabilities: [], kernelPlugins: [], hostPlugins: [], files: [{ path: "bundles/weather/patch.yml", status: "added", baseline: "approved", diff: "+insert", truncated: false }] };
  function setup(answer: (request: ApprovalRequest, signal: AbortSignal) => Promise<ApprovalDecision>, signal = new AbortController().signal) {
    const events: { type: string; data: any }[] = [];
    const sessions = { getOpen: () => ({ append: async (e: any) => { events.push(e); }, flush: async () => {} }) };
    const host = { toolEnvironment: {} };
    const approval = new EvolutionApproval(host as never, sessions as never);
    const requests: ApprovalRequest[] = [];
    const context = { sessionId: "s", agentRunId: "r", callId: "c", signal, requestApproval: async (request: ApprovalRequest, s: AbortSignal) => { requests.push(request); return answer(request, s); } } as unknown as ToolExecutionContext;
    return { approval, context, events, requests };
  }

  it("asks once with the review, approve and deny only, and journals both sides", async () => {
    const t = setup(async request => ({ requestId: request.requestId, kind: "once", decidedAt: new Date().toISOString() }));
    expect(await t.approval.requestPluginEdit(review, t.context)).toEqual({ approved: true });
    const request = t.requests[0]!;
    expect(request.review).toEqual(review);
    expect(request.toolName).toBe("plugin_edit_submit");
    expect(request.reasons[0]?.message).toBe(review.purpose);
    expect(request.supportedLifetimes).toEqual(["once"]);
    expect(request.grantSuggestions).toEqual([]);
    expect(t.events.map(e => e.type)).toEqual(["permission/asked", "permission/decided"]);
    expect(t.events[0]!.data.review).toEqual(review);
    expect(t.events[1]!.data).toMatchObject({ kind: "once" });
  });

  it("hands a deny's reason back", async () => {
    const t = setup(async request => ({ requestId: request.requestId, kind: "deny", code: "user-denied", decidedAt: new Date().toISOString(), reason: "工具名改短一点" }));
    expect(await t.approval.requestPluginEdit(review, t.context)).toEqual({ approved: false, reason: "工具名改短一点" });
    expect(t.events[1]!.data).toMatchObject({ kind: "deny", reason: "工具名改短一点" });
  });

  it("treats a stopped turn as a deny marked stopped", async () => {
    const stop = new AbortController();
    const t = setup(async () => { stop.abort(); throw new Error("cancelled"); }, stop.signal);
    expect(await t.approval.requestPluginEdit(review, t.context)).toEqual({ approved: false, stopped: true });
    expect(t.events.map(e => e.type)).toEqual(["permission/asked", "permission/decided"]);
    expect(t.events[1]!.data).toMatchObject({ kind: "deny", code: "aborted" });
  });

  it("does not take a session-wide grant", async () => {
    const t = setup(async request => ({ requestId: request.requestId, kind: "session", suggestionId: "x", decidedAt: new Date().toISOString() }));
    expect(await t.approval.requestPluginEdit(review, t.context)).toEqual({ approved: false });
    expect(t.events[1]!.data).toMatchObject({ kind: "deny", code: "invalid-decision" });
  });
});
