import { approvalFileArgs, toolPreview } from "@actspace/client/desktop-main";
import type { ApprovalDecideInput, PendingApprovalInfo } from "@actspace/shared";
import { isRecord, type HostApprovalsEvent, type SessionRef } from "@actspace/shared/host-protocol";
import { RUNTIME_FIXED_RENDERER_CHANNELS, type ApprovalRequest, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { DesktopRpc } from "../service";
import { remoteSessionKey, sessionRef } from "./session-router";
import { labelHandPreview } from "./hand-presentation";

function identity(hostId: string, id: string) { return hostId ? `remote-approval:${hostId}:${id}` : id; }
function resourceSummary(request: ApprovalRequest) {
  const labels = request.resources.map(resource => {
    if (resource.kind === "process") return resource.cwd ? `在 ${resource.cwd} 运行命令` : "运行命令";
    const verb = resource.access === "delete" ? "删除" : resource.access === "write" ? "写入" : "读取";
    return `${verb} ${resource.path}`;
  });
  return labels.join("\n") || request.origin?.tool || request.toolName;
}
function details(hostId: string, request: ApprovalRequest) {
  const process = request.resources.find(r => r.kind === "process");
  const executionEnvironment = process?.noSandbox === undefined ? undefined : process.noSandbox ? "real" : "sandbox";
  return { requestId: identity(hostId, request.requestId), ...(hostId ? { hostId } : {}),
    summary: resourceSummary(request), reason: request.reasons.map(r => r.message).join("\n"),
    toolName: request.toolName, origin: request.origin, review: request.review, executionEnvironment,
    ...(request.toolName === "remote_hand" && (request.origin?.tool === "bash" || request.origin?.tool === "pwsh") && request.handCommand
      ? { command: request.handCommand } : {}),
    riskLevel: ["high", "medium", "low"].find(level => request.reasons.some(reason => reason.risk === level)),
    grantSuggestions: request.grantSuggestions, supportedLifetimes: request.supportedLifetimes,
    createdAt: Date.parse(request.requestedAt), expiresAt: Date.parse(request.expiresAt) };
}

type Input = { args: RuntimeJsonValue; workspaceRoot?: string };

// Only the lender's display fields may enter a borrowed approval. In particular
// a missing field is not permission to look at nested arguments or grants.
export function resourceInput(request: ApprovalRequest): Input {
  const { resources, reasons } = request;
  const name = request.origin?.tool ?? request.toolName;
  const fields = approvalFileArgs(name, resources);
  const process = resources.find(resource => resource.kind === "process");
  const justification = reasons.filter(reason => reason.code !== "remote-no-sandbox").map(reason => reason.message).join("\n");
  return { args: {
    ...fields,
    ...(request.origin && !fields.path && ["list_directory", "grep", "glob"].includes(name) ? { path: "[REDACTED]" } : {}),
    ...(name === "bash" || name === "pwsh" ? { command: request.handCommand ?? "", intent: request.handIntent, justification, ...(process?.cwd ? { cwd: process.cwd } : {}) } : {}),
  } };
}

export async function recoveryInput(rpc: DesktopRpc, hostId: string, request: ApprovalRequest): Promise<Input> {
  if (request.origin || request.toolName === "remote_hand") return resourceInput(request);
  const detail = await rpc.request("sessions.tool", { sessionId: request.sessionId, callId: request.callId }, hostId).catch(() => undefined);
  const call = detail?.journal.find(e => e.type === "tool/call" && isRecord(e.data) && e.data.callId === request.callId);
  if (!call || !isRecord(call.data) || !isRecord(call.data.args)) return resourceInput(request);
  return { args: call.data.args, workspaceRoot: detail?.snapshot.workspaceRoot ?? undefined };
}

function approvalPreview(request: ApprovalRequest, sessionId: string, input: Input) {
  const { origin, agentRunId } = request;
  const preview = toolPreview(origin?.tool ?? request.toolName, undefined, {}, { args: input.args },
    undefined, sessionId, agentRunId, "running", input.workspaceRoot);
  const process = request.resources.find(resource => resource.kind === "process");
  if (preview.kind === "bash" && process?.noSandbox !== undefined) preview.sandboxed = !process.noSandbox;
  return origin ? labelHandPreview({ server: origin.serverName, tool: origin.tool, approval: true }, preview) : preview;
}

export class Approvals {
  private readonly refs = new Map<string, SessionRef & { requestId: string }>();
  constructor(private readonly rpc: DesktopRpc, private readonly send: (channel: string, payload: unknown) => void,
    private readonly prepared?: (id: string, request: ApprovalRequest) => Input | undefined) {}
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
      const input = request.origin || request.toolName === "remote_hand" ? resourceInput(request) : this.prepared?.(key, request);
      const preview = input && approvalPreview(request, key, input);
      this.send(RUNTIME_FIXED_RENDERER_CHANNELS.agentStream, { type: "tool_approval_required", sessionId: key, agentRunId: request.agentRunId,
        toolCallId: request.callId, ...details(hostId, request), ...(preview ? { preview } : {}) });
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
        const input = request.origin || request.toolName === "remote_hand" ? resourceInput(request)
          : this.prepared?.(id, request) ?? await recoveryInput(this.rpc, hostId, request);
        const preview = approvalPreview(request, id, input);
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
