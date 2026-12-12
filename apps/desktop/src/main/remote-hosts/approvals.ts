import { toolPreview } from "@actspace/client/sessions";
import type { ApprovalDecideInput, PendingApprovalInfo } from "@actspace/shared";
import { isRecord, type HostApprovalsEvent, type SessionRef } from "@actspace/shared/host-protocol";
import { RUNTIME_FIXED_RENDERER_CHANNELS, type ApprovalRequest } from "@actspace/shared/runtime-v2";
import type { DesktopRpc } from "../service";
import { remoteSessionKey, sessionRef } from "./session-router";
import { displayCall, labelHandPreview } from "./hand-presentation";

function identity(hostId: string, id: string) { return hostId ? `remote-approval:${hostId}:${id}` : id; }
function details(hostId: string, request: ApprovalRequest) {
  const process = request.resources.find(r => r.kind === "process");
  const executionEnvironment = process?.noSandbox === undefined ? undefined : process.noSandbox ? "real" : "sandbox";
  return { requestId: identity(hostId, request.requestId), ...(hostId ? { hostId } : {}),
    summary: JSON.stringify(request.resources), reason: request.reasons.map(r => r.message).join("\n"),
    toolName: request.toolName, origin: request.origin, review: request.review, executionEnvironment,
    ...(request.toolName === "remote_hand" && request.origin?.tool === "bash" && request.handCommand
      ? { command: request.handCommand } : {}),
    riskLevel: ["high", "medium", "low"].find(level => request.reasons.some(reason => reason.risk === level)),
    grantSuggestions: request.grantSuggestions, supportedLifetimes: request.supportedLifetimes,
    createdAt: Date.parse(request.requestedAt), expiresAt: Date.parse(request.expiresAt) };
}

// Hand approval fields are already redacted by the lender. The journal's
// nested tool arguments are private and cannot supply a recovery preview.
function handApprovalPreview(request: ApprovalRequest, sessionId: string, summary: string) {
  const { origin, resources, reasons, agentRunId } = request;
  if (request.toolName !== "remote_hand" || !origin) return;
  if (origin.tool === "read_file") {
    const file = resources.find(resource => resource.kind === "file" && resource.access === "read");
    const path = file?.kind === "file" ? file.path : "";
    return toolPreview(origin.tool, undefined, { summary }, { args: { path } }, undefined, sessionId, agentRunId, "running");
  }
  if (origin.tool === "bash") {
    const justification = reasons.filter(reason => reason.code !== "remote-no-sandbox").map(reason => reason.message).join("\n");
    const preview = toolPreview(origin.tool, undefined, { summary }, { args: { command: request.handCommand ?? "", justification } },
      undefined, sessionId, agentRunId, "running");
    return labelHandPreview({ server: origin.serverName, tool: origin.tool }, preview);
  }
}

export class Approvals {
  private readonly refs = new Map<string, SessionRef & { requestId: string }>();
  constructor(private readonly rpc: DesktopRpc, private readonly send: (channel: string, payload: unknown) => void) {}
  // An approval can arrive on both the host and session topics.
  private readonly settled = new Set<string>();
  clear() { this.refs.clear(); this.settled.clear(); }
  forgetHost(hostId: string) {
    for (const [key, ref] of this.refs) if (ref.hostId === hostId) this.refs.delete(key);
  }
  snapshot(hostId: string, pending: readonly ApprovalRequest[]) {
    this.forgetHost(hostId);
    const groups = new Map<string, ApprovalRequest[]>();
    for (const request of pending) {
      const group = groups.get(request.sessionId) ?? [];
      group.push(request);
      groups.set(request.sessionId, group);
    }
    for (const [sessionId, requests] of groups) this.publish(hostId, { kind: "approvals", sessionId, requests });
  }
  private remember(hostId: string, r: ApprovalRequest) {
    this.refs.set(identity(hostId, r.requestId), { hostId, sessionId: r.sessionId, requestId: r.requestId });
  }
  publish(hostId: string, event: HostApprovalsEvent) {
    const { settled, requests, sessionId } = event;
    const key = remoteSessionKey({ hostId, sessionId });
    for (const [id, ref] of this.refs) if (ref.hostId === hostId && ref.sessionId === sessionId &&
      !requests.some(r => r.requestId === ref.requestId)) this.refs.delete(id);
    if (settled) {
      const requestId = identity(hostId, settled.request.requestId);
      if (!this.settled.has(requestId)) {
        if (this.settled.size >= 512) this.settled.delete(this.settled.values().next().value!);
        this.settled.add(requestId);
        this.send(RUNTIME_FIXED_RENDERER_CHANNELS.agentStream, { type: "tool_approval_resolved", sessionId: key,
          agentRunId: settled.request.agentRunId, toolCallId: settled.request.callId,
          requestId, hostId: hostId || undefined, decision: settled.decision.kind });
      }
    }
    for (const request of requests) {
      const requestId = identity(hostId, request.requestId);
      if (this.refs.has(requestId) || this.settled.has(requestId)) continue;
      this.remember(hostId, request);
      this.send(RUNTIME_FIXED_RENDERER_CHANNELS.agentStream, { type: "tool_approval_required", sessionId: key, agentRunId: request.agentRunId,
        toolCallId: request.callId, ...details(hostId, request) });
    }
  }
  async list(id?: string): Promise<PendingApprovalInfo[]> {
    const ref = id ? sessionRef(id) : undefined;
    const targets = ref ? [ref.hostId] : ["", ...(await this.rpc.request("hosts.list", {})).filter(h => h.state === "connected").map(h => h.hostId)];
    const lists = await Promise.all(targets.map(async hostId => {
      const requests = await this.rpc.request("approvals.list", ref ? { sessionId: ref.sessionId } : {}, hostId)
        .catch(error => { if (!hostId || ref) throw error; return []; });
      return Promise.all(requests.map(async request => {
        this.remember(hostId, request);
        const item = details(hostId, request);
        if (!ref || !id) return item;
        let preview = handApprovalPreview(request, id, item.summary);
        if (!preview) {
          const detail = await this.rpc.request("sessions.tool", { sessionId: ref.sessionId, callId: request.callId }, hostId).catch(() => undefined);
          const call = detail?.journal.find(e => e.type === "tool/call" && isRecord(e.data) && e.data.callId === request.callId);
          const data = call && displayCall(call).data;
          const previewCall = isRecord(data) ? data : { args: { resources: request.resources } };
          preview = toolPreview(request.origin?.tool ?? request.toolName, data ? detail?.snapshot.tools.find(t => t.callId === request.callId) : undefined,
            { summary: item.summary }, previewCall, undefined, id, request.agentRunId, "running", detail?.snapshot.workspaceRoot ?? undefined);
        }
        if (preview.kind === "bash" && item.executionEnvironment) preview.sandboxed = item.executionEnvironment === "sandbox";
        return { ...item, command: preview.kind === "bash" ? preview.command : undefined,
          recovery: { agentRunId: request.agentRunId, toolCallId: request.callId, preview } };
      }));
    }));
    return lists.flat();
  }
  async decide(input: ApprovalDecideInput) {
    const ref = this.refs.get(input.requestId);
    if (!ref || ref.hostId !== (input.hostId ?? "")) throw new Error("审批已失效或来源不符");
    const decision = input.decision === "session" ? { kind: input.decision, suggestionId: input.suggestionId }
      : input.decision === "deny" ? { kind: input.decision, reason: input.reason || undefined } : { kind: input.decision };
    const receipt = await this.rpc.request("approvals.decide", { sessionId: ref.sessionId, requestId: ref.requestId, ...decision }, ref.hostId);
    this.refs.delete(input.requestId);
    return receipt ? { ok: true, receipt } : { ok: true };
  }
}
