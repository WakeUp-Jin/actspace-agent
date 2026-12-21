import { sessionAgentOwner } from "@actspace/shared";
import type { ApprovalDecision, ApprovalRequest, SessionGrant, PermissionMode } from "@actspace/shared/runtime-v2";
import { HostError, HostRequestError, type HostParams, type ApprovalReceipt, type MemberBinding } from "@actspace/shared/host-protocol";
type Settled = { request: ApprovalRequest; decision: ApprovalDecision };
type Answer = HostParams<"approvals.decide">;
export interface MemberApprovalPort {
  commitApproval(input: {
    binding: MemberBinding; answer: Answer; current: PermissionMode;
    prepare(): { decision: ApprovalDecision; grant?: SessionGrant; afterSeq: number };
  }): Promise<ApprovalReceipt>;
}
type Pending = { committed?: boolean; request: ApprovalRequest; settle: (decision: ApprovalDecision) => void };
/** Host owns approval waits; a device disconnect never settles them. */
export class HostApprovalBroker {
  readonly #recorded = new WeakSet<ApprovalDecision>();
  isRecorded(decision: ApprovalDecision) { return this.#recorded.has(decision); }
  readonly #pending = new Map<string, Pending>();
  readonly #listeners = new Set<(sessionId: string, settled?: Settled) => void>();
  subscribe(listener: (sessionId: string, settled?: Settled) => void): () => void { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }
  /** Pending requests, optionally of one session and/or of the sessions one Agent owns (the request carries `ownerAgentId`). */
  list(sessionId?: string, ownerAgentId?: string): readonly ApprovalRequest[] {
    const owner = sessionAgentOwner(ownerAgentId);
    return [...this.#pending.values()].map(value => value.request).filter(request => (sessionId === undefined || request.sessionId === sessionId)
      && (ownerAgentId === undefined || sessionAgentOwner(request.ownerAgentId) === owner));
  }
  #emit(sessionId: string, settled?: Settled) { for (const listener of this.#listeners) { try { listener(sessionId, settled); } catch { /* observational */ } } }
  requestApproval(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalDecision> {
    if (this.#pending.has(request.requestId)) return Promise.reject(new Error("Duplicate approval request"));
    const expires = Date.parse(request.expiresAt);
    if (!Number.isFinite(expires)) return Promise.reject(new Error("Invalid approval expiry"));
    const denied = (code: "aborted" | "timeout"): ApprovalDecision => ({ requestId: request.requestId, kind: "deny", code, decidedAt: new Date().toISOString() });
    if (signal.aborted) return Promise.resolve(denied("aborted"));
    if (expires <= Date.now()) return Promise.resolve(denied("timeout"));
    return new Promise(resolve => {
      const settle = (decision: ApprovalDecision) => {
        if (!this.#pending.delete(request.requestId)) return;
        clearTimeout(timer); signal.removeEventListener("abort", abort); resolve(decision); this.#emit(request.sessionId, { request, decision });
      };
      const abort = () => { if (!pending.committed) settle(denied("aborted")); };
      const pending: Pending = { request, settle };
      const timer = setTimeout(() => { if (!pending.committed) settle(denied("timeout")); }, Math.min(expires - Date.now(), 2_147_483_647));
      this.#pending.set(request.requestId, pending);
      signal.addEventListener("abort", abort, { once: true });
      this.#emit(request.sessionId);
    });
  }
  /** Application requests require an extra local check and a Host-owned window selection. */
  decideApplication(sessionId: string, requestId: string, kind: "once" | "deny") {
    const { decision, request } = this.#prepare(sessionId, requestId, kind);
    if (request.pluginId !== "actspace.computer-use" || request.toolName !== "computer_use")
      throw new HostRequestError("Invalid application request");
    this.#pending.get(requestId)!.settle(decision);
  }
  decide(sessionId: string, requestId: string, kind: "once" | "session" | "deny", suggestionId?: string, reason?: string): void {
    const { decision, request } = this.#prepare(sessionId, requestId, kind, suggestionId, reason);
    if (request.pluginId === "actspace.computer-use" && request.toolName === "computer_use")
      throw new HostError("FORBIDDEN", "This request must be answered from the initiating desktop");
    this.#pending.get(requestId)!.settle(decision);
  }
  prepareMember(answer: Answer, afterSeq: number) {
    const { sessionId, requestId, kind } = answer;
    const { decision, request } = this.#prepare(sessionId, requestId, kind === "full-access" ? "once" : kind,
      kind === "session" ? answer.suggestionId : undefined, kind === "deny" ? answer.reason : undefined);
    if (decision.kind !== "session") return { decision, afterSeq };
    const suggestion = request.grantSuggestions.find(item => item.suggestionId === decision.suggestionId)!;
    const grant: SessionGrant = {
      schemaVersion: 1, grantId: requestId, sessionId, agentId: request.agentId,
      audience: suggestion.audience, action: suggestion.action, access: suggestion.access, selector: suggestion.selector,
      sourceRequestId: requestId, sourceCallId: request.callId, sourceToolName: request.toolName, issuedAt: decision.decidedAt,
    };
    return { decision, grant, afterSeq };
  }
  /** Called only after the executor transaction commits. On restart the wait no longer exists. */
  async applyRecorded(sessionId: string, decision: ApprovalDecision, write: () => Promise<void>) {
    const pending = this.#pending.get(decision.requestId);
    if (pending && pending.request.sessionId !== sessionId) throw new HostError("CONFLICT", "Approval session changed");
    if (pending) pending.committed = true;
    await write();
    if (pending) {
      this.#recorded.add(decision);
      pending.settle(decision);
    }
  }
  #prepare(sessionId: string, requestId: string, kind: "once" | "session" | "deny", suggestionId?: string, reason?: string) {
    const pending = this.#pending.get(requestId);
    if (!pending || pending.committed || pending.request.sessionId !== sessionId) throw new HostError("CONFLICT", "Approval already settled or unavailable");
    const { request, settle } = pending;
    if (Date.parse(request.expiresAt) <= Date.now()) {
      settle({ requestId, kind: "deny", code: "timeout", decidedAt: new Date().toISOString() });
      throw new HostError("CONFLICT", "Approval expired");
    }
    if (kind === "session" && (!suggestionId || !request.grantSuggestions.some(item => item.suggestionId === suggestionId))) throw new HostRequestError("Invalid grant suggestion");
    if (reason !== undefined && kind !== "deny") throw new HostRequestError("A reason can only come with a deny");
    if (kind !== "deny" && !request.supportedLifetimes.includes(kind)) throw new HostRequestError("Unsupported approval lifetime");
    const decidedAt = new Date().toISOString();
    const decision: ApprovalDecision = kind === "deny" ? { requestId, kind, code: "user-denied", decidedAt, ...(reason ? { reason } : {}) } : kind === "session" ? { requestId, kind, suggestionId: suggestionId!, decidedAt } : { requestId, kind, decidedAt };
    return { request, decision };
  }
}
