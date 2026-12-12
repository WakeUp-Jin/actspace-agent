// Examples consumed by the Space and desktop packages. Checked by shared typecheck.
import { serverAgentId, type RemoteSpaceMember } from "../src/space";
import type {
  ApprovalReceipt, CallRecord, CallReceipt, MemberBinding, MemberStatusSnapshot,
  PermissionChange, ServiceCall, PeerRequest, HostResult, HostParams, MemberCapabilities, MemberEnsureReceipt, MemberOperation,
} from "../src/host-protocol";
import type { ApprovalDecideResult } from "../src/ipc/approvals";

export const binding = {
  pairingId: "generation-1", ownerHostId: "mac", spaceId: "spc_alpha", memberId: "join-7",
  hostId: "worker", agentId: "agt_editor",
} satisfies MemberBinding;
const { hostId, agentId } = binding;
export const member = {
  location: "server", agentId: serverAgentId(hostId, agentId), binding, address: { hostId, agentId },
  sessionId: "", addedBy: "user", joinedAt: "2026-12-12T00:00:00Z", serverMode: "agent",
  permissionVersion: 0, permissionMode: "default",
} satisfies RemoteSpaceMember;
export const call = {
  callId: "job-8", sender: "coordinator", target: member.address, binding, input: "校对第二章",
  context: { chapter: 2 }, permissionMode: member.permissionMode,
} satisfies ServiceCall;
export const submit = { method: "call.submit", call } satisfies PeerRequest;
const sessionId = "target-session", callId = call.callId;
export const ensured = { ...member.address, sessionId, workDir: "/work/editor" } satisfies MemberEnsureReceipt;
const ref = { binding, callId, digest: "1".repeat(64) };
export const receipt = {
  ...ref, sessionId, workDir: ensured.workDir, taskId: "task-8", state: "approval", approvalIds: ["review-1"], version: 3,
} satisfies CallReceipt;
export const record = {
  ...ref, sender: call.sender, target: call.target, call, receipt, cancelled: false, pending: null,
  deliveries: [{ recipient: "coordinator", id: "result-8", posted: false, woken: false }],
} satisfies CallRecord;
export const status = {
  connection: "online", pending: 0, queued: 1, running: 0, approval: 1,
  approvalIds: receipt.approvalIds, version: 4, stale: false,
} satisfies MemberStatusSnapshot;
export const change = {
  binding, sessionId, callId, requestId: "edit-1", version: 0, permissionMode: "full-access",
} satisfies PermissionChange;
export const decision = {
  binding, sessionId, callId, approvalId: "review-1", requestId: "review-1", decision: "full-access",
  permissionMode: "default", version: 1,
} satisfies ApprovalReceipt & HostResult<"approvals.decide">;
export const tray = { ok: true, receipt: decision } satisfies ApprovalDecideResult;

const panel = { spaceId: binding.spaceId, agentId: member.agentId };
export const send = { ...panel, input: call.input, requestId: "send-8" } satisfies HostParams<"spaces.sendMember">;
export const sent = { ok: true, value: { callId } } satisfies HostResult<"spaces.sendMember">;
export const stop = { ...panel, callId: sent.value.callId } satisfies HostParams<"spaces.stopMember">;
export const stopped = { ok: true, value: { callIds: [callId] } } satisfies HostResult<"spaces.stopMember">;
export const permission = { ...panel, permissionMode: "auto-review", version: 1 } satisfies HostParams<"spaces.setMemberPermission">;
export const applied = { ok: true, value: { permissionMode: "auto-review", version: 2 } } satisfies HostResult<"spaces.setMemberPermission">;
export const viewed = { spaceId: panel.spaceId, viewId: binding.memberId } satisfies HostParams<"spaces.markViewed">;
export const localViewed = { spaceId: panel.spaceId, viewId: "local-session" } satisfies HostParams<"spaces.markViewed">;
export function userActions(caps: MemberCapabilities) {
  return { canView: caps.userForwarding && caps.output, canAnswer: caps.userForwarding && caps.approvals };
}

const offer = { binding, sessionId, callId, requestId: "member-file-1" };
const upload = { binding, sessionId, requestId: "owner-file-1" };
const file = { name: "notes.txt", size: 12, sha256: "a".repeat(64) };
export const memberFiles = [
  { ...offer, method: "file.send", payload: { ...file, artifactId: "artifact-1" } },
  { ...offer, method: "file.read", payload: { offset: 0, length: file.size } },
  { ...offer, method: "file.lookup", payload: {} },
  { ...upload, method: "file.upload", payload: { op: "begin", ...file } },
  { ...upload, method: "file.place", payload: { uploadId: "finished-upload", spaceName: "编辑部" } },
  { ...upload, method: "file.lookup", payload: {} },
] satisfies MemberOperation[];
