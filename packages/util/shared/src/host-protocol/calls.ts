import type { RuntimeJsonValue } from "../runtime-v2/host-dto";
import type { PermissionMode } from "../runtime-v2/permission";
import type { AgentModelRef } from "../space/agent";
import type * as Hand from "./hand";

export const OUTBOX_ITEM_BYTES = 768 * 1024;
export const FINAL_REPLY_BYTES = 64 * 1024;
/** Transport deadline for one exchange. The durable call itself never expires. */
export function peerRequestTimeout(request: PeerRequest): number {
  const body = request.method === "file.send" ? request.payload : null;
  const size = body && typeof body === "object" && "size" in body ? body.size : 0;
  const mib = typeof size === "number" && Number.isSafeInteger(size) && size > 0 ? Math.ceil(size / 1048576) : 0;
  return Math.min(600_000, 60_000 + 5000 * mib);
}

export type InstanceAddress = { hostId: string; agentId: string; sessionId?: string };
/** The optional execution directory is display metadata. Never copy it into an address or a submission. */
export type MemberEnsureReceipt = Required<InstanceAddress> & { workDir?: string };
export function isMemberWorkDir(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 4096 && !value.includes("\0");
}
export type MemberCapabilities = {
  calls: boolean; memberTools: boolean; approvals: boolean; output: boolean; userForwarding: boolean;
};
export type PublishedInstance = {
  agentId: string; name: string; avatar: number; description: string; model: AgentModelRef | null; runnable: boolean;
};
export type MemberBinding = Readonly<{
  pairingId: string; ownerHostId: string; spaceId: string; memberId: string; hostId: string; agentId: string;
}>;
export type ServiceCall = {
  callId: string; binding: MemberBinding; target: InstanceAddress; sender: string; input: string;
  context?: RuntimeJsonValue; permissionMode: PermissionMode;
};
export type CallUsage = {
  requests: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number;
  totalTokens: number; costUsd: number; unpricedRequests: number; approvalMs: number; durationMs: number;
  subagents: number; models: Record<string, number>; tools: Record<string, { calls: number; failures: number }>;
};
export type CallResult = {
  outcome: "completed" | "failed" | "interrupted" | "cancelled"; reply: string; truncated?: boolean;
  error?: string; address?: InstanceAddress; usage: CallUsage;
};
export type CallRef = { binding: MemberBinding; callId: string; digest: string };
export type CallReceipt = CallRef & {
  workDir?: string;
  version: number; state: "queued" | "running" | "approval" | "done"; sessionId?: string;
  taskId?: string; approvalIds?: string[]; result?: CallResult;
};
export type PermissionReceipt = {
  binding: MemberBinding; sessionId: string; requestId: string; callId?: string;
  permissionMode: PermissionMode; version: number; stale?: boolean;
};
export type ApprovalReceipt = PermissionReceipt & {
  callId: string; approvalId: string; decision: "deny" | "once" | "session" | "full-access";
};
export type PermissionChange = Omit<PermissionReceipt, "stale">;
export type BindingAction = "deactivate" | "hand" | "agent" | "archive" | "restore";
export type BindingChange = { binding: MemberBinding; requestId: string; action: BindingAction };
export type BindingReceipt = BindingChange & { kept: string[]; cancelled: string[] };
export type ResultDelivery = { id: string; recipient: string; posted: boolean; woken: boolean };
export type CallRecord = CallRef & {
  /** A cancellation received before the original call has only a digest. */
  sender?: string; target?: InstanceAddress;
  call?: ServiceCall; pending: "submit" | "cancel" | "result" | null;
  cancelled: boolean; receipt?: CallReceipt; removed?: boolean; deliveries: ResultDelivery[];
};
export type MemberStatusSnapshot = {
  connection: "online" | "offline" | "removed"; pending: number; queued: number; running: number;
  approval: number; approvalIds: string[]; version: number; stale: boolean;
};
export interface MemberPort {
  send(input: string, sender: string, context?: RuntimeJsonValue): Promise<string>;
  wake(): Promise<void>;
  status(): Promise<MemberStatusSnapshot>;
  result(callId: string): Promise<CallResult | undefined>;
  stop(callId?: string): Promise<void>;
  setPermission(mode: PermissionMode, version: number): Promise<import("../space/space").SpaceMemberPermissionReceipt>;
  archive(archived: boolean): Promise<void>;
  workDir(): Promise<string | undefined>;
}

export interface CallExecutor {
  ensure(binding: MemberBinding, sessionId: string): Promise<string | undefined>;
  submit(sessionId: string, call: ServiceCall, mode: PermissionMode): Promise<string>;
  inspect(sessionId: string, callId: string): Promise<{
    taskId: string; state: CallReceipt["state"]; result?: CallResult; approvalIds?: string[];
  } | null>;
  cancel(sessionId: string, callId: string): Promise<void>;
  permission(sessionId: string, mode: PermissionMode): Promise<void>;
  archive(sessionId: string, archived: boolean): Promise<void>;
}
export type MemberOperation = {
  method: "member.message" | "board.read" | "board.update" | "file.send" | "file.read" | "file.upload" | "file.place" | "file.lookup";
  binding: MemberBinding; callId?: string; requestId: string; sessionId: string; payload: RuntimeJsonValue;
};
/** Reverse requests use the same hand parameter validators as ordinary Host RPC. */
export type HandOperation =
  | { method: "hand.changed" | "hand.tools"; params: Record<string, never> }
  | { method: "hand.evaluate"; params: Hand.HandEvaluateParams }
  | { method: "hand.call"; params: Hand.HandCallParams }
  | { method: "hand.readOutput"; params: Hand.HandReadOutputParams }
  | { method: "hand.result"; params: Hand.HandResultParams }
  | { method: "hand.cancel"; params: Hand.HandCancelParams };
export function isHandOperation(v: unknown): v is HandOperation {
  if (!v || typeof v !== "object" || !("method" in v) || !("params" in v) ||
      !v.params || typeof v.params !== "object" || Array.isArray(v.params)) return false;
  switch (v.method) {
    case "hand.changed": case "hand.tools": return Object.keys(v.params).length === 0;
    case "hand.evaluate": case "hand.call": case "hand.result": case "hand.cancel": case "hand.readOutput": return true;
    default: return false;
  }
}
export type PeerRequest =
  | HandOperation
  | { method: "member.capabilities" }
  | { method: "roster.watch" | "roster.unwatch" | "roster.changed" }
  | { method: "member.ensure"; binding: MemberBinding }
  | ({ method: "binding.change" } & BindingChange)
  | { method: "call.submit"; call: ServiceCall }
  | ({ method: "call.cancel" | "call.lookup" } & CallRef)
  | { method: "call.result" | "call.progress"; receipt: CallReceipt }
  | ({ method: "permission.set" } & PermissionChange)
  | { method: "permission.lookup"; binding: MemberBinding; requestId: string }
  | { method: "permission.sync"; receipt: PermissionReceipt | ApprovalReceipt }
  | MemberOperation;
export type PeerResponse = RuntimeJsonValue | MemberCapabilities | CallReceipt | BindingReceipt | PermissionReceipt | ApprovalReceipt
  | MemberEnsureReceipt | PublishedInstance[];
export type OutboxItem = Extract<PeerRequest, { method: "binding.change" | "call.submit" }>
  | (CallRef & { method: "call.cancel" }) | { method: "call.result"; receipt: CallReceipt }
  | (MemberOperation & { method: "member.message" });

export function validBinding(value: unknown): value is MemberBinding {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 6) return false;
  return ["ownerHostId", "hostId", "agentId", "pairingId", "spaceId", "memberId"].every(key => {
    const id = Reflect.get(value, key);
    return typeof id === "string" && id.length > 0 && id.length <= 256 && !id.includes("\0");
  });
}
export function validMode(mode: unknown): mode is PermissionMode {
  return mode === "default" || mode === "auto-review" || mode === "full-access";
}
export function isPeerRequest(v: unknown): v is PeerRequest {
  if (!v || typeof v !== "object" || !("method" in v)) return false;
  if (isHandOperation(v)) return true;
  const id = (s: unknown) => typeof s === "string" && s.length > 0 && s.length <= 256 && !s.includes("\0");
  const p = v as Record<string, unknown>;
  const only = (...keys: string[]) => Object.keys(p).every(k => k === "method" || keys.includes(k));
  switch (p.method) {
    case "member.capabilities": case "roster.watch": case "roster.unwatch": case "roster.changed": return only();
    case "member.ensure": return only("binding") && validBinding(p.binding);
    case "binding.change": return only("binding","action","requestId") && validBinding(p.binding) && id(p.requestId)
      && ["deactivate", "hand", "agent", "archive", "restore"].some(a => a === p.action);
    case "call.submit": {
      const call = p.call as Partial<ServiceCall> | null;
      return only("call") && !!call && id(call.callId) && validBinding(call.binding) && validMode(call.permissionMode)
        && !!call.target && Object.keys(call.target).every(k => ["hostId","agentId","sessionId"].includes(k))
        && id(call.target.hostId) && id(call.target.agentId)
        && (call.target.sessionId === undefined || id(call.target.sessionId)) && id(call.sender) && typeof call.input === "string";
    }
    case "call.cancel": case "call.lookup":
      return only("binding","callId","digest") && validBinding(p.binding) && id(p.callId) && typeof p.digest === "string" && /^[a-f0-9]{64}$/.test(p.digest);
    case "call.progress": case "call.result": case "permission.sync": {
      const r = p.receipt as Partial<CallReceipt & PermissionReceipt> | null;
      return only("receipt") && !!r && validBinding(r.binding) && Number.isSafeInteger(r.version) && (p.method === "permission.sync"
        ? id(r.requestId) && id(r.sessionId) && validMode(r.permissionMode)
        : id(r.callId) && id(r.digest) && (r.workDir === undefined || (id(r.sessionId) && isMemberWorkDir(r.workDir))));
    }
    case "permission.set": return only("binding","sessionId","callId","version","requestId","permissionMode")
      && Number(p.version) >= 0 && validBinding(p.binding) && id(p.requestId) && id(p.sessionId)
      && (p.callId === undefined || id(p.callId)) && Number.isSafeInteger(p.version) && validMode(p.permissionMode);
    case "permission.lookup": return only("binding","requestId") && validBinding(p.binding) && id(p.requestId);
    case "member.message": case "board.read": case "board.update": case "file.send":
    case "file.read": case "file.upload": case "file.place": case "file.lookup":
      return only("binding","sessionId","callId","requestId","payload") && validBinding(p.binding)
        && (p.callId === undefined || id(p.callId)) && id(p.requestId) && id(p.sessionId) && "payload" in p;
    default: return false;
  }
}
