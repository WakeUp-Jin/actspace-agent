import { randomUUID } from "node:crypto";
import { DEFAULT_AGENT_ID } from "@actspace/shared";
import {
  FINAL_REPLY_BYTES, HostError, isHandOperation, isPeerRequest, isRecord, validBinding, validMode,
  type BindingAction, type CallExecutor, type CallReceipt, type CallRecord, type CallResult,
  type HostCapabilities, type MemberCapabilities, type MemberEnsureReceipt, isMemberWorkDir,
  type InstanceAddress, type MemberBinding, type MemberOperation, type MemberStatusSnapshot,
  type PeerIdentity, type PeerRequest, type PeerResponse, type PermissionChange,
  type PermissionReceipt, type ServiceCall,
} from "@actspace/shared/host-protocol";
import { bounded, CallStore, checkTarget, conflict, denied, digest, empty, key, match, same, type RecordRow } from "./call-store.js";
import type { ApplyApproval, MemberAnswer } from "./member-approval.js";
import { clamp, Incoming, reference, temporary } from "./incoming.js";
import { PeerDirectory, type Links } from "./peer-directory.js";
import type { ServerAgentRoster } from "./hand-spaces.js";

export interface DeliveryPort {
  changed?(binding?: MemberBinding): void;
  remind?(id: string, record: CallRecord): Promise<void>;
  post(id: string, recipient: string, record: CallRecord): Promise<void>;
  wake(id: string, recipient: string, record: CallRecord): Promise<void>;
}
function validateResult(r: CallResult) {
  if (!r || !["completed", "failed", "cancelled", "interrupted"].includes(r.outcome)
    || typeof r.reply !== "string" || Buffer.byteLength(r.reply) > FINAL_REPLY_BYTES || !isRecord(r.usage)) denied();
  const fields = Object.keys(empty().usage);
  if (Object.keys(r).some(k => !["outcome","reply","truncated","error","address","usage"].includes(k))
    || Object.keys(r.usage).some(k => !fields.includes(k))
    || (r.error !== undefined && typeof r.error !== "string")
    || (r.truncated !== undefined && typeof r.truncated !== "boolean")) denied();
  const numbers = fields.filter(k => k !== "models" && k !== "tools");
  const valid = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
  if (!numbers.every(k => valid(Reflect.get(r.usage, k))) || !isRecord(r.usage.models) || !isRecord(r.usage.tools)
    || !Object.values(r.usage.models).every(valid) || !Object.values(r.usage.tools).every(t => t && Object.keys(t).length === 2 && valid(t.calls) && valid(t.failures))) denied();
}
function addressMatches(a: InstanceAddress, b: MemberBinding) {
  return Object.keys(a).length === 3 && a.hostId === b.hostId && a.agentId === b.agentId && !!a.sessionId && typeof a.sessionId === "string";
}
export class PeerCalls {
  private store: CallStore;
  private incoming: Incoming;
  private directory: PeerDirectory;
  private off: (() => void)[];
  private timer?: NodeJS.Timeout;
  private running = new Map<string, Promise<void>>();
  private closed = false;
  private delivery?: DeliveryPort;
  private member?: (p: MemberOperation) => Promise<PeerResponse>;
  private stale = new Set<string>();
  private progress = new Map<string, number>();
  constructor(root: string, private peers: Links, roster: () => ServerAgentRoster | undefined,
    private capabilities: () => HostCapabilities = () => ({})) {
    this.store = new CallStore(root);
    this.incoming = new Incoming(this.store, peers);
    this.directory = new PeerDirectory(peers, roster);
    this.off = [
      peers.onRequest((peer, p) => this.receive(peer, p)),
      peers.subscribe((peer, state) => {
        if (state === "offline" || state === "removed") this.progress.clear();
        if (state === "removed") this.store.remove(peer.pairingId);
        if (state === "online") {
          for (const row of this.store.active("calls")) if (row.binding.pairingId === peer.pairingId) this.stale.add(key(row.binding));
          this.kick();
        }
        this.delivery?.changed?.();
        void this.directory.update(peer, state).catch(() => {});
      }),
    ];
  }
  start() {
    if (this.timer || this.closed) return;
    // A crash can separate revoking the credential from clearing its outbox.
    // Both local registries have been loaded before the business profile starts.
    const orphaned = new Set<string>();
    for (const kind of ["changes", "permissions", "calls", "messages"] as const)
      for (const { binding } of this.store.active(kind))
        if (!this.peers.identity(binding.pairingId)) orphaned.add(binding.pairingId);
    for (const id of orphaned) this.store.remove(id);
    this.directory.start();
    for (const peer of this.peers.online()) void this.directory.update(peer, "online").catch(() => {});
    this.timer = setInterval(() => this.kick(), 1000);
    this.timer.unref();
    this.kick();
  }
  setExecutor(executor: CallExecutor) { this.incoming.executor = executor; }
  setDelivery(port: DeliveryPort) {
    this.delivery = port;
    this.kick();
    return () => { if (this.delivery === port) this.delivery = undefined; };
  }
  activeCalls(binding: MemberBinding) {
    return this.store.active("calls", binding).filter(row => row.side === "caller" && row.receipt?.state !== "done" && !row.cancelled);
  }
  bindingState(binding: MemberBinding) {
    const lane = this.store.lane(binding);
    return { archived: !!lane.archived, hand: !!lane.hand, inactive: !!lane.inactive };
  }
  setMemberHandler(fn: (p: MemberOperation) => Promise<PeerResponse>) {
    this.member = fn;
    return () => { if (this.member === fn) this.member = undefined; };
  }
  async recoverApprovals(apply: ApplyApproval) {
    this.incoming.applyApproval = apply;
    await this.incoming.replayApprovals();
  }
  commitApproval(input: MemberAnswer) {
    return this.incoming.serial(input.binding, () => this.incoming.approve(input));
  }
  async preflight(binding: MemberBinding, hand = false): Promise<MemberCapabilities> {
    const lane = this.owner(binding);
    if (lane.inactive || lane.archived) denied();
    const id = binding.pairingId;
    const result = await this.peers.request(id, { method: "member.capabilities" });
    const fields = ["calls", "memberTools", "approvals", "output"] as const;
    for (const name of fields) if (!isRecord(result) || result[name] !== true)
      throw new HostError("MISSING_CAPABILITY", "Missing member capability " + name);
    const roster = await this.peers.request(id, { method: "roster.watch" });
    if (!Array.isArray(roster) || !roster.some(r => r.agentId === binding.agentId && (r.runnable === true || (hand && binding.agentId === DEFAULT_AGENT_ID))))
      throw new HostError("MISSING_CAPABILITY", "Instance is not published or cannot run");
    return { calls: true, memberTools: true, approvals: true, output: true,
      userForwarding: this.peers.identity(id)?.direction === "acceptor" };
  }
  admit(b: MemberBinding, sid: string, id?: string) { return this.incoming.admit(b, sid, id); }
  ceiling(b: MemberBinding) { return this.peers.policy(b.pairingId).permissionCeiling; }
  get(pairingId: string, callId: string) { return this.store.get("calls", pairingId, callId); }
  page(binding: MemberBinding, after = 0, limit = 50) {
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) denied();
    this.store.lane(binding);
    return this.store.page(binding, after, limit);
  }
  address(b: MemberBinding): InstanceAddress {
    return { hostId: b.hostId, agentId: b.agentId, sessionId: this.store.lane(b).sessionId };
  }
  private owner(b: MemberBinding) {
    if (!validBinding(b) || b.ownerHostId !== this.peers.localHostId() || b.hostId === b.ownerHostId) denied();
    this.peers.policy(b.pairingId);
    const peer = this.peers.identity(b.pairingId);
    if (!peer || b.hostId !== peer.hostId) denied();
    const lane = this.store.lane(b);
    if (lane.removed) denied();
    return lane;
  }
  /** The address, permission and board can change between panel retries. Compare the original user intent. */
  repeatedInput(binding: MemberBinding, callId: string, sender: string, input: string) {
    const old = this.get(binding.pairingId, callId);
    if (!old) return false;
    if (old.side !== "caller" || !same(binding, old.binding) || old.inputDigest !== digest([sender, input])) conflict();
    return true;
  }
  submit(call: ServiceCall, recipients: readonly string[]): string {
    const request = { method: "call.submit", call } as const;
    if (!isPeerRequest(request)) denied();
    bounded(request);
    const { binding, callId } = call;
    const lane = this.owner(binding);
    const hash = digest(call);
    const old = this.get(binding.pairingId, callId);
    if (old) {
      if (old.side !== "caller" || old.digest !== hash || !same(binding, old.binding)) conflict();
      return callId;
    }
    if (lane.inactive || lane.hand || lane.archived) denied();
    checkTarget(call, lane.sessionId);
    const deliveries = [...new Set(recipients)].map(recipient => ({
      recipient, id: "result-" + digest([binding.pairingId, callId, recipient]), posted: false, woken: false,
    }));
    bounded({ request, deliveries });
    this.store.transaction(() => {
      lane.version++;
      this.store.save(lane);
      this.store.record({ side: "caller", binding, callId, digest: hash, call, sender: call.sender, target: call.target,
        inputDigest: digest([call.sender, call.input]), cancelled: false, pending: "submit", deliveries });
    });
    this.delivery?.changed?.(binding);
    this.kick();
    return callId;
  }
  private stop(row: RecordRow, handSwitch = false) {
    if (row.receipt?.state === "done" || row.removed) return;
    row.cancelled = true;
    if (row.pending !== "cancel") delete row.retry;
    row.pending = "cancel";
    row.handSwitch = handSwitch;
    if (!handSwitch) row.deliveries = [];
    this.store.record(row);
  }
  cancel(b: MemberBinding, callId: string) {
    this.owner(b);
    const row = this.get(b.pairingId, callId);
    if (!row || !same(row.binding, b) || row.side !== "caller") denied();
    this.store.transaction(() => {
      const lane = this.store.lane(b);
      this.stop(row);
      this.store.save({ ...lane, version: lane.version + 1 });
    });
    this.delivery?.changed?.(b);
    this.kick();
  }
  change(binding: MemberBinding, action: BindingAction, requestId: string = randomUUID()) {
    const lane = this.owner(binding);
    if (!isPeerRequest({ method: "binding.change", binding, action, requestId })) denied();
    if ((action === "archive" || action === "restore") && this.peers.identity(binding.pairingId)?.direction !== "acceptor") denied();
    const old = this.store.get("changes", binding.pairingId, requestId);
    if (old) {
      if (old.action !== action || !same(old.binding, binding) || old.incoming) conflict();
      return requestId;
    }
    if (lane.inactive || ((action === "hand" || action === "agent") && binding.agentId !== DEFAULT_AGENT_ID)) denied();
    this.store.transaction(() => {
      if (action === "deactivate") lane.inactive = true;
      if (action === "agent" || action === "hand") lane.hand = action === "hand";
      if (action === "archive" || action === "restore") lane.archived = action === "archive";
      this.store.save(lane);
      const uncertain: string[] = [];
      if (lane.inactive || lane.archived || lane.hand) for (const row of this.activeCalls(binding)) {
        const switching = action === "hand" && !lane.archived;
        if (switching) { row.handSwitch = true; this.store.record(row); }
        if (lane.inactive || lane.archived || !row.attempted) this.stop(row, switching);
        else if (row.pending === "submit") uncertain.push(row.callId);
      }
      this.store.put("changes", requestId, { binding, action, requestId, uncertain }, true);
    });
    this.kick();
    return requestId;
  }
  changeReceipt(b: MemberBinding, requestId: string) {
    const row = this.store.get("changes", b.pairingId, requestId);
    if (row && !same(row.binding, b)) denied();
    return row?.receipt;
  }
  workDir(binding: MemberBinding) { return this.store.lane(binding).workDir; }
  async ensure(binding: MemberBinding): Promise<MemberEnsureReceipt> {
    const lane = this.owner(binding);
    if (lane.inactive || lane.hand || lane.archived) denied();
    this.store.save(lane);
    const response = await this.peers.request(binding.pairingId, { method: "member.ensure", binding });
    if (!isRecord(response)) denied();
    const { workDir, ...address } = response;
    if (typeof address.sessionId !== "string" || !address.sessionId || address.sessionId.length > 128 ||
      address.hostId !== binding.hostId || address.agentId !== binding.agentId || Object.keys(address).length !== 3 ||
      workDir !== undefined && !isMemberWorkDir(workDir)) denied();
    const current = this.owner(binding);
    if (current.inactive || current.hand || current.archived || current.sessionId && current.sessionId !== address.sessionId) denied();
    this.store.save({ ...current, created: true, sessionId: address.sessionId, workDir });
    this.delivery?.changed?.(binding);
    return { hostId: binding.hostId, agentId: binding.agentId, sessionId: address.sessionId, workDir };
  }
  permission(binding: MemberBinding) { return this.store.lane(binding).permission; }
  /** The panel sees a single increasing version even across first session allocation. */
  memberPermission(binding: MemberBinding) {
    const { preset, permission } = this.store.lane(binding);
    return permission ? { permissionMode: permission.permissionMode, version: (preset?.version ?? 0) + permission.version } : preset;
  }
  async setMemberPermission(binding: MemberBinding, permissionMode: ServiceCall["permissionMode"], version: number) {
    // A missing acknowledgement does not mean the remote task has not started.
    // Resolve its identity without waiting for the delivery pump (which can be waiting for Space).
    const uncertain = this.activeCalls(binding).find(row => row.attempted && !row.receipt);
    if (uncertain) {
      const result = await this.peers.request(binding.pairingId, { method: "call.lookup", ...reference(uncertain) });
      if (!result) conflict("First submission is still unconfirmed");
      if (!isRecord(result) || !validBinding(result.binding)) denied();
      const receipt = result as CallReceipt;
      match(uncertain, receipt);
      this.accept(receipt);
    }
    const lane = this.owner(binding);
    const current = this.memberPermission(binding);
    if (current && version !== current.version) return { ...current, stale: true };
    if (!current && version !== 0) conflict("Unknown member permission version");
    const { sessionId } = lane;
    if (!sessionId) {
      const preset = { permissionMode, version: version + 1 };
      // Never change a digest once it may have reached the peer. Unsent letters
      // and their preset commit together, including across an owner restart.
      this.store.transaction(() => {
        for (const row of this.activeCalls(binding)) {
          if (row.attempted || !row.call) conflict("First submission is still unconfirmed");
          const mode = clamp(row.call.permissionMode, permissionMode);
          if (mode === row.call.permissionMode) continue;
          row.call.permissionMode = mode;
          row.digest = digest(row.call);
          this.store.record(row);
        }
        this.store.save({ ...lane, preset });
      });
      return preset;
    }
    const active = this.activeCalls(binding).find(row => row.receipt?.taskId);
    const offset = lane.preset?.version ?? 0;
    const receipt = await this.setPermission({ binding, sessionId, permissionMode,
      version: version - offset, requestId: randomUUID(), callId: active?.callId });
    return { ...receipt, version: receipt.version + offset };
  }
  private sync(r: PermissionReceipt) {
    const lane = this.owner(r.binding);
    if (!lane.sessionId || r.sessionId !== lane.sessionId || !validMode(r.permissionMode) || !Number.isSafeInteger(r.version) || r.version < 0) denied();
    if (r.callId) {
      const row = this.get(r.binding.pairingId, r.callId);
      if (!row || row.side !== "caller" || !same(row.binding, r.binding)) denied();
    }
    if ((lane.permission?.version ?? 0) < r.version) this.store.save({ ...lane, permission: r });
    return r;
  }
  async setPermission(input: PermissionChange) {
    const { binding, requestId } = input;
    if (this.owner(binding).sessionId !== input.sessionId) denied();
    const id = binding.pairingId;
    const row = this.store.get("permissions", id, requestId);
    if (row && row.digest !== digest(input)) conflict();
    if (row?.receipt) return row.receipt;
    this.store.put("permissions", requestId, { binding, requestId, digest: digest(input) }, true);
    const response = await this.peers.request(id, { ...input, method: "permission.set" });
    return this.permissionResponse(binding, requestId, response);
  }
  private permissionResponse(binding: MemberBinding, requestId: string, response: unknown) {
    const r = response as PermissionReceipt;
    if (!r || !validBinding(r.binding) || r.requestId !== requestId || !same(binding, r.binding)) denied();
    const record = this.store.get("permissions", binding.pairingId, requestId);
    if (record && !same(binding, record.binding)) denied();
    this.sync(r);
    this.delivery?.changed?.(binding);
    if (record) this.store.put("permissions", requestId, { ...record, receipt: r });
    return r;
  }
  async lookupPermission(binding: MemberBinding, requestId: string) {
    this.owner(binding);
    const r = await this.peers.request(binding.pairingId, { method: "permission.lookup", binding, requestId });
    return r === null ? null : this.permissionResponse(binding, requestId, r);
  }
  status(b: MemberBinding): MemberStatusSnapshot {
    const lane = this.store.lane(b);
    const online = this.peers.online().some(p => p.pairingId === b.pairingId);
    const result: MemberStatusSnapshot = { connection: lane.removed || !this.peers.identity(b.pairingId) ? "removed" : online ? "online" : "offline",
      stale: !online || this.stale.has(key(b)), pending: 0, queued: 0, running: 0, approval: 0, approvalIds: [], version: lane.version };
    for (const row of this.store.active("calls", b)) {
      if (row.retry) result.stale = true;
      if (row.cancelled || row.receipt?.state === "done") continue;
      result[row.receipt?.state ?? "pending"]++;
      result.approvalIds.push(...row.receipt?.approvalIds ?? []);
    }
    return result;
  }
  private accept(receipt: CallReceipt) {
    const { binding, callId, sessionId, state, version, result } = receipt;
    const lane = this.owner(binding);
    const row = this.get(binding.pairingId, callId);
    if (!row || row.side !== "caller" || row.removed) denied();
    match(row, receipt);
    if (Object.keys(receipt).some(k => !["binding","callId","digest","version","state","sessionId","workDir","taskId","approvalIds","result"].includes(k)) ||
      (receipt.workDir !== undefined && (!sessionId || !isMemberWorkDir(receipt.workDir))) ||
      (receipt.taskId !== undefined && (typeof receipt.taskId !== "string" || !receipt.taskId)) ||
      (sessionId !== undefined && (typeof sessionId !== "string" || !sessionId || sessionId.length > 128)) ||
      (state !== "done" && !sessionId) ||
      (receipt.approvalIds !== undefined && (!Array.isArray(receipt.approvalIds) || !receipt.approvalIds.every(v => typeof v === "string" && v))) ||
      !["queued","running","approval","done"].includes(state) || !Number.isSafeInteger(version) || version < 1 ||
      (!!result !== (state === "done")) || (sessionId && lane.sessionId && sessionId !== lane.sessionId)) denied();
    if (result) {
      validateResult(result);
      if (result.address && (!addressMatches(result.address, binding) || result.address.sessionId !== sessionId)) denied();
    }
    if (row.receipt?.state === "done") {
      if (result && digest(row.receipt.result) !== digest(result)) conflict();
      return;
    }
    if (row.receipt && row.receipt.version >= version) return;
    if (state === "done" || row.pending !== "cancel") delete row.retry;
    row.waits = state === "approval" ? (receipt.approvalIds ?? []).map(id =>
      row.waits?.find(w => w.id === id) ?? { id, since: Date.now() }) : undefined;
    row.receipt = receipt;
    if (sessionId) { lane.sessionId = sessionId; lane.created = true; row.target = { hostId: binding.hostId, agentId: binding.agentId, sessionId }; }
    if (receipt.workDir !== undefined) lane.workDir = receipt.workDir;
    if (state === "done" || row.pending === "submit") row.pending = null;
    if (state === "done") {
      if (!row.handSwitch && (row.cancelled || result?.outcome === "cancelled")) row.deliveries = [];
      delete row.call;
    }
    lane.version++;
    this.store.transaction(() => { this.store.save(lane); this.store.record(row); });
    this.delivery?.changed?.(binding);
  }
  private async receive(peer: PeerIdentity, p: PeerRequest): Promise<PeerResponse> {
    if (this.closed || !isPeerRequest(p) || isHandOperation(p)) denied();
    bounded(p);
    switch (p.method) {
      case "member.capabilities": {
        const caps = this.capabilities();
        return { calls: !!this.incoming.executor && this.peers.policy(peer.pairingId).calls,
          memberTools: !!this.member, approvals: !!caps["approvals.list"] && !!caps["approvals.decide"],
          output: !!caps["sessions.output"], userForwarding: peer.direction === "initiator" };
      }
      case "roster.watch": return this.directory.watch(peer);
      case "roster.unwatch": this.directory.unwatch(peer.pairingId); return null;
      case "roster.changed": void this.directory.update(peer, "refresh").catch(() => {}); return null;
      case "call.result": case "call.progress": case "permission.sync": {
        const { binding } = p.receipt;
        if (binding.pairingId !== peer.pairingId || peer.hostId !== binding.hostId) denied();
        if (p.method === "permission.sync") {
          const r = p.receipt;
          if ("approvalId" in r) {
            if (!r.callId || !r.approvalId || typeof r.approvalId !== "string") denied();
          } else if (!this.store.get("permissions", binding.pairingId, r.requestId)) denied();
          this.permissionResponse(binding, r.requestId, r);
          return null;
        }
        if ((p.method === "call.result") !== (p.receipt.state === "done")) denied();
        this.accept(p.receipt);
        this.kick();
        return null;
      }
    }
    const binding = p.method === "call.submit" ? p.call.binding : p.binding;
    return this.incoming.serial(binding, async () => {
      if ("payload" in p) return this.operation(p, peer);
      const lane = this.incoming.check(peer, binding);
      switch (p.method) {
        case "member.ensure": return this.incoming.ensure(lane);
        case "binding.change":
          if ((p.action === "archive" || p.action === "restore") && peer.direction !== "initiator") denied();
          return this.incoming.change(lane, p);
        case "permission.lookup": return this.incoming.readPermission(binding, p.requestId);
        case "permission.set": return this.incoming.permission(lane, p);
        case "call.submit": return this.incoming.submit(lane, p.call);
        case "call.cancel": return this.incoming.cancel(lane, p);
        case "call.lookup": return this.incoming.lookup(lane, p);
        default: return denied();
      }
    });
  }
  private operation(p: MemberOperation, peer?: PeerIdentity): Promise<PeerResponse> {
    const b = p.binding;
    const lane = this.store.lane(b);
    const localOwner = this.peers.localHostId() === b.ownerHostId;
    const back = ["member.message", "board.read", "board.update", "file.send"].includes(p.method);
    if (peer && (peer.pairingId !== b.pairingId || peer.hostId !== (localOwner ? b.hostId : b.ownerHostId))) denied();
    if (lane.removed || lane.inactive || (lane.sessionId && lane.sessionId !== p.sessionId)) denied();
    if (p.method !== "file.lookup" && (lane.archived || (lane.hand && !p.callId))) denied();
    if (p.method !== "file.lookup" && (peer ? localOwner : !localOwner) !== back) denied();
    if (back || p.callId) {
      const row = p.callId && this.get(b.pairingId, p.callId);
      if (!row || !same(row.binding, b) || row.cancelled || row.removed ||
        (row.receipt?.state === "done" && p.method !== "member.message" && p.method !== "file.lookup")) denied();
    } else if (!lane.created) denied();
    if (!peer) return this.peers.request(b.pairingId, p) as Promise<PeerResponse>;
    if (!this.member) throw new HostError("MISSING_CAPABILITY", "Member operation unavailable");
    if (p.method !== "member.message") return this.member(p);
    const record = this.store.get("received", b.pairingId, p.requestId);
    const hash = digest(p);
    if (record) {
      if (record.digest !== hash || !same(record.binding, b)) conflict();
      return Promise.resolve(record.response);
    }
    return this.member(p).then(() => {
      const response = { requestId: p.requestId };
      this.store.put("received", p.requestId, { binding: b, digest: hash, response });
      return response;
    });
  }
  send(p: MemberOperation) {
    if (!isPeerRequest(p)) denied();
    bounded(p);
    if (p.method !== "member.message") return this.operation(p);
    const old = this.store.get("messages", p.binding.pairingId, p.requestId);
    if (old) {
      const { sent: _, rejected, ...original } = old;
      if (digest(original) !== digest(p)) conflict();
      if (rejected) conflict(rejected);
      if (old.sent) return Promise.resolve({ requestId: p.requestId });
    } else {
      const lane = this.store.lane(p.binding);
      if (!p.callId || !this.admit(p.binding, p.sessionId, p.callId) || !lane.created) denied();
      this.store.put("messages", p.requestId, p, true);
    }
    const { binding, requestId } = p;
    if (!this.peers.online().some(peer => peer.pairingId === binding.pairingId))
      return Promise.resolve({ requestId, queued: true });
    return this.sendLetter(binding, requestId);
  }
  // An earlier pass may already have taken its snapshot. Wait for that pass,
  // then let the same pump deliver this letter if it is still in the outbox.
  private async sendLetter(binding: MemberBinding, requestId: string) {
    const id = key(binding);
    const saved = () => {
      if (this.closed) throw new HostError("MAINTENANCE", "Service closed", true);
      const row = this.store.get("messages", binding.pairingId, requestId);
      if (row?.rejected) conflict(row.rejected);
      if (this.store.lane(binding).removed) denied();
      return row?.sent;
    };
    const running = this.running.get(id);
    if (running) await running;
    if (!saved()) await this.flushBinding(id, binding);
    return saved() ? { requestId } : { requestId, queued: true };
  }
  private kick() {
    if (!this.closed && this.timer) queueMicrotask(() => { void this.flush(); });
  }
  async flush() {
    if (this.closed) return;
    const lanes = new Map<string, MemberBinding>();
    for (const table of ["changes", "permissions", "calls", "messages"] as const)
      for (const { binding } of this.store.active(table)) lanes.set(key(binding), binding);
    await Promise.all([...lanes].map(([id, b]) => this.flushBinding(id, b)));
  }
  private flushBinding(id: string, b: MemberBinding) {
    const active = this.running.get(id);
    if (active) return active;
    const work = this.pump(b).then(
      () => { if (this.stale.delete(id)) this.delivery?.changed?.(b); },
      () => { if (!this.stale.has(id)) { this.stale.add(id); this.delivery?.changed?.(b); } },
    ).finally(() => { this.running.delete(id); });
    this.running.set(id, work);
    return work;
  }
  private async pump(b: MemberBinding) {
    const id = b.pairingId;
    const owner = this.peers.localHostId() === b.ownerHostId;
    if (!owner) await this.incoming.serial(b, () => this.incoming.tick(b));
    await this.deliver(b);
    if (!this.peers.online().some(p => p.pairingId === id && p.hostId === (owner ? b.hostId : b.ownerHostId))) return;
    const changes = this.store.active("changes", b).filter(c => !c.incoming);
    changes.sort((a, c) => Number(c.action === "deactivate") - Number(a.action === "deactivate"));
    for (const change of changes) {
      if (change.action !== "deactivate" && this.store.lane(b).inactive) {
        this.store.put("changes", change.requestId, change);
        continue;
      }
      // A switch back may already have new calls behind it. Close only the old
      // generation before the executor starts accepting work again.
      if (change.action === "agent" || change.action === "restore") {
        for (const row of this.store.active("calls", b)) if (row.pending === "cancel") {
          if (row.retry && row.retry.after > Date.now()) return;
          await this.transmit(row);
        }
      }
      const { action, requestId, binding } = change;
      const ack = await this.peers.request(id, { action, requestId, binding, method: "binding.change" });
      if (!isRecord(ack) || ack.requestId !== change.requestId || !validBinding(ack.binding) || !same(b, ack.binding) || ack.action !== change.action) denied();
      if (!Array.isArray(ack.kept) || !Array.isArray(ack.cancelled)) denied();
      const receipt = ack as import("@actspace/shared/host-protocol").BindingReceipt;
      this.store.transaction(() => {
        if (change.action === "hand") for (const row of this.activeCalls(binding)) {
          if (row.handSwitch && receipt.kept.includes(row.callId)) this.store.record({ ...row, kept: true });
        }
        if (change.action === "hand") for (const callId of change.uncertain ?? []) {
          const row = this.get(id, callId);
          if (row?.pending === "submit" && !receipt.kept.includes(callId)) this.stop(row, true);
        }
        this.store.put("changes", change.requestId, { ...change, receipt });
      });
    }
    for (const p of this.store.active("permissions", b)) {
      if (p.approval) continue;
      if (p.sync && p.receipt) {
        if (await this.peers.request(id, { method: "permission.sync", receipt: p.receipt }) !== null) conflict();
        this.store.put("permissions", p.requestId, { ...p, sync: false });
      } else if (!p.apply && !await this.lookupPermission(b, p.requestId)) this.store.put("permissions", p.requestId, p);
    }
    for (const message of this.store.active("messages", b)) {
      if (!this.store.lane(b).inactive) {
        try {
          const ack = await this.operation(message);
          if (!isRecord(ack) || !("requestId" in ack) || ack.requestId !== message.requestId) conflict();
        }
        catch (error) {
          if (temporary(error)) throw error;
          if (!(error instanceof HostError) || !["FORBIDDEN", "CONFLICT", "NOT_FOUND"].includes(error.kind)) continue;
          this.store.put("messages", message.requestId, { ...message, rejected: error.message });
          continue;
        }
      }
      this.store.put("messages", message.requestId, { ...message, sent: true });
    }
    for (const initial of this.store.active("calls", b)) {
      if (this.closed || this.store.active("changes", b).some(c => !c.incoming)) return;
      const row = this.get(id, initial.callId)!;
      if (row.removed) continue;
      if (row.side === "executor") {
        if (!row.receipt) continue;
        const progressKey = JSON.stringify([id, row.callId]);
        if (row.pending === "result") {
          this.progress.delete(progressKey);
          const ack = await this.peers.request(id, { method: "call.result", receipt: row.receipt }).catch(() => undefined);
          if (ack === undefined) continue;
          if (ack !== null) conflict();
          row.pending = null;
          this.store.record(row);
        } else if (this.progress.get(progressKey) !== row.receipt.version) {
          const ack = await this.peers.request(id, { method: "call.progress", receipt: row.receipt }).catch(() => undefined);
          if (ack === null) this.progress.set(progressKey, row.receipt.version);
        }
        continue;
      }
      if (row.receipt?.state === "done") continue;
      // An unconfirmed submission must keep its position until lookup resolves it.
      // A known task already has a position on the executor.
      if (row.retry && row.retry.after > Date.now()) {
        if (row.pending === "submit") break;
      } else {
        try { await this.transmit(row); }
        catch (error) {
          if (!row.receipt || temporary(error)) throw error;
        }
      }
    }
    await this.deliver(b);
    if (owner && this.delivery?.remind) for (const row of this.activeCalls(b)) {
      for (const wait of row.waits ?? []) {
        if (wait.notified || Date.now() < wait.since + 600_000) continue;
        await this.delivery.remind(wait.id, row);
        const current = this.get(id, row.callId)!;
        const pending = current.waits?.find(w => w.id === wait.id);
        if (pending) { pending.notified = true; this.store.record(current); }
      }
    }
  }
  private async sendCall(row: RecordRow, request: PeerRequest) {
    try {
      return await this.peers.request(row.binding.pairingId, request);
    } catch (error) {
      const current = this.get(row.binding.pairingId, row.callId)!;
      if (temporary(error) || current.removed || current.receipt?.state === "done" || current.pending !== row.pending) throw error;
      // Only a failed submission consumes the submission budget. A lookup or
      // cancellation failure says nothing about the outcome of the task.
      if (request.method === "call.submit") {
        current.failures = (current.failures ?? 0) + 1;
        current.error = error instanceof Error && error.message || "Call failed";
      } else {
        const failures = Math.min(7, (current.retry?.failures ?? 0) + 1);
        const delay = failures < 3 ? 0 : Math.min(30_000, 2 ** (failures - 2) * 1000);
        current.retry = { failures, after: Date.now() + delay };
      }
      this.store.record(current);
      this.delivery?.changed?.(row.binding);
      throw error;
    }
  }
  private async transmit(row: RecordRow) {
    const id = row.binding.pairingId;
    const ref = reference(row);
    const send = (p: PeerRequest) => this.sendCall(row, p);
    let receipt: unknown;
    if (row.pending === "cancel") {
      receipt = await send({ ...ref, method: "call.cancel" });
    } else {
      if (row.attempted) receipt = await send({ ...ref, method: "call.lookup" });
      if (!row.attempted || receipt === null) {
        const current = this.get(id, row.callId)!;
        if (current.pending !== "submit" || !current.call || this.store.active("changes", row.binding).length) return;
        // Even the last submission may have succeeded without an ACK. Only
        // an explicit negative lookup permits a local failure receipt.
        if (receipt === null && (current.failures ?? 0) >= 3) {
          this.accept({ ...ref, version: 1, state: "done", result: empty(current.error) });
          return;
        }
        delete current.retry;
        current.attempted = true;
        this.store.record(current);
        receipt = await send({ method: "call.submit", call: current.call });
      }
    }
    if (!isRecord(receipt) || !validBinding(receipt.binding)) denied();
    const valid = receipt as CallReceipt;
    match(row, valid);
    this.accept(valid);
    const latest = this.get(id, row.callId)!;
    const cancelled = row.pending === "cancel" && latest.pending === "cancel";
    if (cancelled || (latest.retry && latest.pending !== "cancel")) {
      if (cancelled) latest.pending = null;
      delete latest.retry;
      this.store.record(latest);
      this.delivery?.changed?.(row.binding);
    }
  }
  private async deliver(b: MemberBinding) {
    const delivery = this.delivery;
    if (!delivery) return;
    for (const row of this.store.active("calls", b)) {
      if (!row.receipt?.result || row.side !== "caller") continue;
      for (const d of row.deliveries) {
        if (!d.posted) {
          await delivery.post(d.id, d.recipient, row);
          d.posted = true;
          this.store.record(row);
        }
        if (!d.woken) {
          await delivery.wake(d.id, d.recipient, row);
          d.woken = true;
          this.store.record(row);
        }
      }
    }
  }
  async dispose() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    for (const off of this.off) off();
    this.directory.dispose();
    await Promise.all(this.running.values());
    await this.incoming.drain();
    this.store.db.close();
  }
}
