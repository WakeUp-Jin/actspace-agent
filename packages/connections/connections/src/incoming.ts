import { randomUUID } from "node:crypto";
import { DEFAULT_AGENT_ID } from "@actspace/shared";
import {
  HostError, type ApprovalReceipt, type BindingChange, type BindingReceipt, type CallExecutor, type CallReceipt, type CallRef,
  type CallResult, type MemberBinding, type PeerIdentity, type PermissionChange, type PermissionReceipt, type ServiceCall,
} from "@actspace/shared/host-protocol";
import type { PermissionMode } from "@actspace/shared/runtime-v2";
import { bounded, checkTarget, conflict, denied, digest, empty, key, match, same,
  type CallStore, type Lane, type RecordRow } from "./call-store.js";
import type { ApplyApproval, MemberAnswer } from "./member-approval.js";
import type { Links } from "./peer-directory.js";

export function clamp(mode: PermissionMode, limit: PermissionMode) {
  if (limit === "default" || mode === "default") return "default";
  return limit === "auto-review" ? limit : mode;
}
export function temporary(e: unknown) {
  return e instanceof Error && (e.name === "HostDisconnectedError" ||
    ("kind" in e && (e.kind === "LIMIT_EXCEEDED" || e.kind === "MAINTENANCE")));
}
export function reference(row: CallRef): CallRef {
  return { binding: row.binding, callId: row.callId, digest: row.digest };
}
export class Incoming {
  executor?: CallExecutor;
  private tails = new Map<string, Promise<unknown>>();
  constructor(private store: CallStore, private links: Links) {}
  private port() {
    if (!this.executor) throw new HostError("MAINTENANCE", "Execution service not ready", true);
    return this.executor;
  }
  serial<T>(b: MemberBinding, fn: () => Promise<T>) {
    const id = key(b);
    const task = (this.tails.get(id) ?? Promise.resolve()).then(fn);
    const tail = task.then(() => {}, () => {}).finally(() => {
      if (this.tails.get(id) === tail) this.tails.delete(id);
    });
    this.tails.set(id, tail);
    return task;
  }
  async drain() { await Promise.all(this.tails.values()); }
  admit(b: MemberBinding, sid: string, callId?: string) {
    const lane = this.store.lane(b);
    if (lane.inactive || lane.removed || lane.archived || lane.sessionId !== sid) return false;
    if (!callId) return !lane.hand;
    const row = this.store.get("calls", b.pairingId, callId);
    return !!row && row.side === "executor" && !row.cancelled && !row.removed && same(b, row.binding)
      && row.receipt?.state !== "done" && (!lane.hand || row.receipt?.state === "running" || row.receipt?.state === "approval");
  }
  check(peer: PeerIdentity, b: MemberBinding) {
    if (b.hostId !== this.links.localHostId() || peer.hostId !== b.ownerHostId || peer.pairingId !== b.pairingId) denied();
    return this.store.lane(b);
  }
  private enabled(lane: Lane) {
    if (lane.inactive || lane.removed || lane.hand || lane.archived || !this.links.policy(lane.binding.pairingId).calls) denied();
  }
  async ensure(lane: Lane) {
    this.enabled(lane);
    return this.create(lane);
  }
  private async create(lane: Lane) {
    const { binding } = lane;
    if (!lane.sessionId) {
      lane.sessionId = randomUUID();
      this.store.save(lane);
    }
    const workDir = await this.port().ensure(binding, lane.sessionId);
    if (!lane.created || lane.workDir !== workDir) {
      lane.workDir = workDir;
      lane.created = true;
      this.store.save(lane);
    }
    return { hostId: binding.hostId, agentId: binding.agentId, sessionId: lane.sessionId, workDir };
  }
  private done(row: RecordRow, result: CallResult) {
    if (row.receipt?.sessionId) {
      const { hostId, agentId } = row.binding;
      row.target = { hostId, agentId, sessionId: row.receipt.sessionId };
      result = { ...result, address: row.target };
    }
    const receipt: CallReceipt = { ...reference(row), ...row.receipt, state: "done", result,
      version: (row.receipt?.version ?? 0) + 1, approvalIds: [] };
    bounded({ method: "call.result", receipt });
    row.receipt = receipt;
    row.pending = "result";
    delete row.call;
    this.store.record(row);
    return receipt;
  }
  private find(ref: CallRef) {
    const old = this.store.get("calls", ref.binding.pairingId, ref.callId);
    if (old) {
      if (old.side !== "executor") conflict();
      match(old, ref);
    }
    return old;
  }
  async submit(lane: Lane, call: ServiceCall) {
    const ref = { binding: call.binding, callId: call.callId, digest: digest(call) };
    const old = this.find(ref);
    if (old) return this.resume(lane, old);
    checkTarget(call, lane.sessionId);
    const row: RecordRow = { ...ref, side: "executor", call, sender: call.sender, target: call.target, cancelled: false, pending: null, deliveries: [] };
    try { this.enabled(lane); }
    catch { return this.done(row, empty("Member is not accepting calls")); }
    this.store.transaction(() => { this.store.save(lane); this.store.record(row); });
    return this.resume(lane, row);
  }
  async lookup(lane: Lane, ref: CallRef) {
    const row = this.find(ref);
    return row ? this.resume(lane, row) : null;
  }
  async cancel(lane: Lane, ref: CallRef) {
    const row = this.find(ref);
    if (!row) {
      this.store.save(lane);
      return this.done({ ...reference(ref), side: "executor", pending: null, cancelled: true, deliveries: [] }, empty());
    }
    if (row.receipt?.state === "done") return row.receipt;
    row.cancelled = true;
    this.store.record(row);
    return this.resume(lane, row);
  }
  private async resume(lane: Lane, row: RecordRow): Promise<CallReceipt> {
    if (row.receipt?.state === "done") return row.receipt;
    try {
      return await this.advance(lane, row);
    } catch (error) {
      if (temporary(error) || row.receipt?.taskId) throw error;
      // A lost acknowledgement from submit can leave a real task. Recover
      // that task before accounting for a failure or releasing the lane.
      if (lane.sessionId && lane.created) {
        // An unavailable ledger cannot prove that submission failed.
        const task = await this.port().inspect(lane.sessionId, row.callId);
        if (task) return this.observe(lane, row, task);
      }
      row.failures = (row.failures ?? 0) + 1;
      this.store.record(row);
      if (row.failures < 3 && !(error instanceof HostError)) throw error;
      return this.done(row, empty(error instanceof HostError ? error.message : "Member execution failed"));
    }
  }
  private async observe(lane: Lane, row: RecordRow, task: NonNullable<Awaited<ReturnType<CallExecutor["inspect"]>>>) {
    const sid = lane.sessionId!;
    const prev = row.receipt;
    const changed = prev?.state !== task.state || !prev.taskId || JSON.stringify(prev.approvalIds) !== JSON.stringify(task.approvalIds);
    row.receipt = { ...reference(row), state: task.state, taskId: task.taskId, sessionId: sid, workDir: lane.workDir,
      approvalIds: task.approvalIds, version: (prev?.version ?? 0) + Number(changed) };
    if (task.result) return this.done(row, task.result);
    if (changed) this.store.record(row);
    if (row.cancelled || lane.inactive) await this.port().cancel(sid, row.callId);
    return row.receipt;
  }
  private async advance(lane: Lane, row: RecordRow) {
    const port = this.port();
    const sid = lane.sessionId;
    const head = this.store.head(lane.binding);
    if (row.receipt && !row.receipt.taskId && head?.callId !== row.callId && !row.cancelled && !lane.inactive && !lane.hand && !lane.archived)
      return row.receipt;
    const task = sid && lane.created ? await port.inspect(sid, row.callId) : null;
    if (task) return this.observe(lane, row, task);
    if (row.receipt?.taskId) throw new Error("Accepted task unavailable");
    if (row.cancelled || lane.inactive || lane.hand || lane.archived) return this.done(row, empty());
    if (!row.call) conflict();
    const address = await this.create(lane);
    // Queue positions are durable call rows. Only the head may enter the task scheduler.
    if (!row.receipt) {
      row.receipt = { ...reference(row), state: "queued", sessionId: address.sessionId, workDir: address.workDir, version: 1 };
      this.store.record(row);
    }
    if (head?.callId === row.callId) {
      const mode = clamp(lane.permission?.permissionMode ?? row.call.permissionMode,
        this.links.policy(row.binding.pairingId).permissionCeiling);
      row.receipt.taskId = await port.submit(address.sessionId, row.call, mode);
      row.receipt.version++;
      this.store.record(row);
    }
    return row.receipt;
  }
  async tick(b: MemberBinding) {
    const lane = this.store.lane(b);
    if (lane.removed) return;
    for (const change of this.store.active("changes", b)) if (change.incoming) await this.change(lane, change);
    await this.replayApprovals(b);
    for (const pending of this.store.active("permissions", b)) if (pending.apply)
      await this.apply(lane, pending.digest, pending.apply);
    const first = this.store.head(b);
    if (first) await this.resume(lane, first);
  }
  async change(lane: Lane, change: BindingChange) {
    const { binding, requestId, action } = change;
    const old = this.store.get("changes", binding.pairingId, requestId);
    if (old && (!old.incoming || !same(old.binding, binding) || action !== old.action)) conflict();
    if (old?.receipt) return old.receipt;
    if (lane.inactive && action !== "deactivate") denied();
    if ((action === "hand" || action === "agent") && binding.agentId !== DEFAULT_AGENT_ID) denied();
    const receipt: BindingReceipt = { binding, requestId, action, kept: [], cancelled: [] };
    const pending = { binding, requestId, action, incoming: true };
    this.store.transaction(() => {
      this.store.put("changes", requestId, pending, true);
      if (action === "deactivate") lane.inactive = true;
      if (action === "agent" || action === "hand") lane.hand = action === "hand";
      if (action === "archive" || action === "restore") lane.archived = action === "archive";
      this.store.save(lane);
    });
    if (action === "deactivate" || action === "hand" || action === "archive") {
      for (const row of this.store.active("calls", binding)) {
        if (row.side !== "executor" || row.receipt?.state === "done") continue;
        const task = lane.sessionId && lane.created ? await this.port().inspect(lane.sessionId, row.callId) : null;
        if (action === "hand" && (task?.state === "running" || task?.state === "approval")) {
          receipt.kept.push(row.callId);
          await this.resume(lane, row);
        } else {
          const result = await this.cancel(lane, row);
          if (!result.result || result.result.outcome === "cancelled") receipt.cancelled.push(row.callId);
        }
      }
    }
    if (lane.created && lane.sessionId && (action === "archive" || action === "restore"))
      await this.port().archive(lane.sessionId, action === "archive");
    this.store.put("changes", requestId, { ...pending, receipt });
    return receipt;
  }
  async readPermission(b: MemberBinding, id: string) {
    const old = this.store.get("permissions", b.pairingId, id);
    if (old && !same(old.binding, b)) denied();
    if (old?.approval) await this.replayApprovals(b);
    return old?.receipt ?? null;
  }
  applyApproval?: ApplyApproval;
  async replayApprovals(binding?: MemberBinding) {
    for (const row of this.store.active("permissions", binding)) {
      if (!row.approval) continue;
      if (!this.applyApproval) throw new HostError("MAINTENANCE", "Approval journal unavailable", true);
      await this.applyApproval(row.approval);
      this.store.put("permissions", row.requestId, { ...row, approval: undefined }, true);
    }
  }
  /** The authenticated Host supplies prepare. No peer request can settle a broker wait. */
  async approve({ binding, answer, current, prepare }: MemberAnswer) {
    const { sessionId, requestId } = answer;
    const hash = digest({ binding, answer });
    await this.replayApprovals(binding);
    const old = this.store.get("permissions", binding.pairingId, requestId);
    if (old) {
      if (old.digest !== hash || !old.receipt || !("approvalId" in old.receipt))
        conflict("Approval already settled");
      return old.receipt as ApprovalReceipt;
    }
    const callId = this.store.head(binding)?.callId;
    if (!callId || !requestId || !this.admit(binding, sessionId, callId)) conflict("Approval unavailable");
    const task = await this.port().inspect(sessionId, callId);
    if (task?.state !== "approval" || !task.approvalIds?.includes(requestId)) conflict("Approval unavailable");
    const lane = this.store.lane(binding);
    if (!this.admit(binding, sessionId, callId) || !this.links.identity(binding.pairingId)) denied();
    const requested = answer.kind === "full-access" ? answer.kind : lane.permission?.permissionMode ?? current;
    const mode = clamp(requested, this.links.policy(binding.pairingId).permissionCeiling);
    const receipt: ApprovalReceipt = { binding, sessionId, requestId, callId, approvalId: requestId,
      decision: answer.kind, permissionMode: mode, version: (lane.permission?.version ?? 0) + 1 };
    // Recheck expiry/abort and the suggestion synchronously. Nothing can settle the
    // wait between that check and the durable write. In particular no await here.
    const approval = { ...prepare(), receipt };
    this.store.transaction(() => {
      this.store.save({ ...lane, permission: receipt });
      this.store.put("permissions", requestId, { binding, requestId, digest: hash, receipt, approval, sync: true }, true);
    });
    await this.replayApprovals(binding);
    return receipt;
  }
  async permission(lane: Lane, input: PermissionChange) {
    const { binding, sessionId, callId, requestId, version } = input;
    await this.replayApprovals(binding);
    const hash = digest(input);
    const old = this.store.get("permissions", binding.pairingId, requestId);
    if (old && old.digest !== hash) conflict();
    if (old?.receipt) return old.receipt;
    if (old?.apply) return this.apply(lane, hash, old.apply);
    this.enabled(lane);
    if (!lane.created || lane.sessionId !== sessionId) denied();
    const live = this.store.head(binding);
    if ((live?.receipt?.taskId ? live.callId : undefined) !== callId) denied();
    const current = lane.permission?.version ?? 0;
    const stale = current !== version;
    const receipt: PermissionReceipt = { binding, requestId, sessionId, callId,
      permissionMode: stale ? lane.permission?.permissionMode ?? "default" :
        clamp(input.permissionMode, this.links.policy(binding.pairingId).permissionCeiling),
      version: stale ? current : current + 1, ...(stale ? { stale } : {}) };
    this.store.put("permissions", requestId, { binding, requestId, digest: hash, apply: receipt }, true);
    return this.apply(lane, hash, receipt);
  }
  private async apply(lane: Lane, hash: string, receipt: PermissionReceipt) {
    const { binding, sessionId, requestId } = receipt;
    if (!receipt.stale && (lane.permission?.version ?? 0) < receipt.version)
      await this.port().permission(sessionId, receipt.permissionMode);
    this.store.transaction(() => {
      if (!receipt.stale && (lane.permission?.version ?? 0) < receipt.version) {
        lane.permission = receipt;
        this.store.save(lane);
      }
      this.store.put("permissions", requestId, { binding, requestId, digest: hash, receipt });
    });
    return receipt;
  }
}
