import { createHash, randomUUID } from "node:crypto";
import type { HarnessAuthorizer } from "@actspace/harness-control";
import type { PluginEditDecision } from "@actspace/plugin-manager";
import type { ToolExecutionContext } from "@actspace/tool-runtime";
import { coreEvent, truncatePluginEditReview, type ApprovalDecision, type ApprovalRequest, type CoreEventDataMap, type PluginEditReview } from "@actspace/shared/runtime-v2";
import type { AgentRuntimeHostPort } from "./agent-host-port.js";
import type { RuntimeSessionController } from "../session/session-controller.js";

/** Approvals the Harness asks of the user: Host authorization of a selection, and the one approval of a plugin edit submit. */
export class EvolutionApproval {
  constructor(private readonly host: AgentRuntimeHostPort, private readonly sessions: RuntimeSessionController) {}
  readonly authorize: HarnessAuthorizer = async (request, context) => await this.host.authorizeHarness?.(request, context) ?? null;
  /**
   * The one approval of a plugin edit submit (design 14 §2.4, plan T4.2): the request carries the review, offers
   * approve and deny only (no "allow for this session"), and goes to the user directly, not through auto-review.
   * Request and decision are written into the submitting Session like any tool approval. A stopped turn or an
   * expired request counts as a deny; a deny's reason goes back to the Agent.
   */
  async requestPluginEdit(review: PluginEditReview, context: ToolExecutionContext): Promise<PluginEditDecision> {
    const requestApproval = context.requestApproval ?? this.host.toolEnvironment.approvalBroker?.requestApproval.bind(this.host.toolEnvironment.approvalBroker);
    if (!requestApproval) throw new Error("提交插件修改需要 Host 的审批通道，这个 Host 没有提供。");
    const session = this.sessions.getOpen(context.sessionId);
    if (!session) throw new Error(`提交插件修改需要发起提交的会话 ${context.sessionId} 是打开的。`);
    if (context.signal.aborted) return { approved: false, stopped: true };
    const requestId = randomUUID();
    const expiresAt = Date.now() + (this.host.toolEnvironment.approvalTimeoutMs ?? 3 * 60 * 60_000);
    const shown = truncatePluginEditReview(review);
    const request: ApprovalRequest = {
      schemaVersion: 1, requestId, callId: context.callId, sessionId: context.sessionId, agentRunId: context.agentRunId, agentId: `main:${context.sessionId}`,
      pluginId: "actspace.plugin-manager", toolName: "plugin_edit_submit", definitionDigest: "plugin-edit-v1",
      normalizedArgsDigest: createHash("sha256").update(JSON.stringify(shown)).digest("hex"),
      reasons: [{ code: "PLUGIN_EDIT", message: review.purpose, risk: "high" }], resources: [], grantSuggestions: [], supportedLifetimes: ["once"],
      requestedAt: new Date().toISOString(), expiresAt: new Date(expiresAt).toISOString(), review: shown,
    };
    // Journal 只收纯 JSON，值是 undefined 的字段也会被拒。Host 给的决定先按 JSON 复制一份再写。
    // perf-allow: once per plugin edit submit (asked + decided), not on a per-request path.
    const append = async <T extends "permission/asked" | "permission/decided">(type: T, data: CoreEventDataMap[T]) => { await session.append(coreEvent(type, JSON.parse(JSON.stringify(data)) as CoreEventDataMap[T])); await session.flush(); };
    await append("permission/asked", request);
    const timeout = AbortSignal.timeout(Math.max(1, expiresAt - Date.now()));
    const signal = AbortSignal.any([context.signal, timeout]);
    const deny = (code: Extract<ApprovalDecision, { kind: "deny" }>["code"]): ApprovalDecision => ({ requestId, kind: "deny", code, decidedAt: new Date().toISOString() });
    let decision: ApprovalDecision;
    try {
      decision = await requestApproval(request, signal);
    } catch (error) {
      if (!signal.aborted) {
        await append("permission/decided", deny("broker-unavailable"));
        throw error;
      }
      decision = deny(context.signal.aborted ? "aborted" : "timeout");
    }
    if (context.signal.aborted && decision.kind !== "deny") decision = deny("aborted");
    const valid = decision.requestId === requestId && Number.isFinite(Date.parse(decision.decidedAt)) && (decision.kind === "deny" || (decision.kind === "once" && Date.now() < expiresAt));
    if (!valid) decision = deny("invalid-decision");
    await append("permission/decided", decision);
    if (decision.kind === "once") return { approved: true };
    if (decision.kind === "deny" && decision.code === "aborted") return { approved: false, stopped: true };
    if (decision.kind === "deny" && decision.code === "timeout") return { approved: false, reason: "审批超时，没有得到回应" };
    return { approved: false, ...(decision.kind === "deny" && decision.reason ? { reason: decision.reason } : {}) };
  }
}
