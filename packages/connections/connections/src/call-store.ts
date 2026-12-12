import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homePath } from "@actspace/shared";
import {
  HostError, OUTBOX_ITEM_BYTES, type BindingChange, type BindingReceipt, type CallRecord, type CallRef,
  type CallResult, type MemberBinding, type MemberOperation, type PeerResponse, type PermissionReceipt, type ServiceCall,
} from "@actspace/shared/host-protocol";

export function digest(value: unknown) {
  // Canonical object order, including nested context. Array order is significant.
  return createHash("sha256").update(JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)).digest("hex");
}
export function bounded(value: unknown) {
  if (Buffer.byteLength(JSON.stringify(value)) > OUTBOX_ITEM_BYTES)
    throw new HostError("LIMIT_EXCEEDED", "Outbox item exceeds 768 KiB");
}
export function key(b: MemberBinding) {
  return JSON.stringify([b.pairingId, b.ownerHostId, b.spaceId, b.memberId]);
}
export function same(a: MemberBinding, b: MemberBinding) {
  return key(a) === key(b) && a.hostId === b.hostId && a.agentId === b.agentId;
}
export function conflict(message = "Call conflict"): never { throw new HostError("CONFLICT", message); }
export function denied(): never { throw new HostError("FORBIDDEN", "Invalid member route"); }
export function match(row: CallRecord, ref: CallRef) {
  if (!same(row.binding, ref.binding) || row.callId !== ref.callId || row.digest !== ref.digest) conflict();
}
export function checkTarget(call: ServiceCall, sessionId?: string) {
  if (call.target.hostId !== call.binding.hostId || call.target.agentId !== call.binding.agentId ||
    (call.target.sessionId !== undefined && call.target.sessionId !== sessionId) ||
    /^(restart:|background-wake:)/.test(call.callId)) denied();
}
export function empty(error?: string): CallResult {
  return { outcome: error ? "failed" : "cancelled", reply: "", ...(error ? { error } : {}),
    usage: { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
      totalTokens: 0, costUsd: 0, unpricedRequests: 0, approvalMs: 0, durationMs: 0, subagents: 0, models: {}, tools: {} } };
}
export type Lane = {
  /** Owner-side revisions before a session exists. The executor counts independently from zero. */
  preset?: Pick<PermissionReceipt, "permissionMode" | "version">;
  workDir?: string;
  binding: MemberBinding; sessionId?: string; created?: boolean; inactive?: boolean; hand?: boolean;
  archived?: boolean; removed?: boolean; permission?: PermissionReceipt; version: number;
};
export type RecordRow = CallRecord & {
  kept?: boolean;
  inputDigest?: string;
  handSwitch?: boolean; waits?: { id: string; since: number; notified?: boolean }[];
  side: "caller" | "executor"; attempted?: boolean; failures?: number; error?: string;
  retry?: { failures: number; after: number };
};
type Rows = {
  lanes: Lane;
  calls: RecordRow;
  changes: BindingChange & { receipt?: BindingReceipt; incoming?: boolean; uncertain?: string[] };
  permissions: { binding: MemberBinding; requestId: string; digest: string; receipt?: PermissionReceipt; apply?: PermissionReceipt; sync?: boolean; approval?: import("./member-approval.js").PendingApproval };
  messages: MemberOperation & { sent?: boolean; rejected?: string };
  received: { binding: MemberBinding; digest: string; response: PeerResponse };
};
export type Table = keyof Rows;

/** A call row is its outbox entry. The partial index excludes settled history from every pump. */
export class CallStore {
  readonly db: DatabaseSync;
  constructor(root: string) {
    mkdirSync(root, { recursive: true });
    this.db = new DatabaseSync(homePath(root, "peerCalls"));
    this.db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS records (
        kind TEXT NOT NULL, pairing TEXT NOT NULL, id TEXT NOT NULL, lane TEXT NOT NULL,
        body TEXT NOT NULL, work INTEGER NOT NULL, UNIQUE(kind,pairing,id));
      CREATE INDEX IF NOT EXISTS live ON records(kind,lane) WHERE work=1;
      CREATE INDEX IF NOT EXISTS member ON records(lane,kind);`);
  }
  transaction<T>(fn: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = fn(); this.db.exec("COMMIT"); return result; }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  get<K extends Table>(kind: K, pairing: string, id: string): Rows[K] | undefined {
    const row = this.db.prepare("SELECT body FROM records WHERE kind=? AND pairing=? AND id=?").get(kind, pairing, id);
    return row && JSON.parse(String(row.body));
  }
  put<K extends Table>(kind: K, id: string, item: Rows[K], work = false) {
    this.db.prepare(`INSERT INTO records(kind,pairing,id,lane,body,work) VALUES(?,?,?,?,?,?)
      ON CONFLICT(kind,pairing,id) DO UPDATE SET body=excluded.body,work=excluded.work`)
      .run(kind, item.binding.pairingId, id, key(item.binding), JSON.stringify(item), Number(work));
  }
  active<K extends Table>(kind: K, binding?: MemberBinding): Rows[K][] {
    const rows = binding
      ? this.db.prepare("SELECT body FROM records WHERE work=1 AND kind=? AND lane=? ORDER BY rowid").all(kind, key(binding))
      : this.db.prepare("SELECT body FROM records WHERE work=1 AND kind=? ORDER BY rowid").all(kind);
    return rows.map(r => JSON.parse(String(r.body)));
  }
  head(binding: MemberBinding): RecordRow | undefined {
    const row = this.db.prepare(`SELECT body FROM records WHERE work=1 AND kind='calls' AND lane=?
      AND json_extract(body,'$.side')='executor' AND json_extract(body,'$.receipt.state') IS NOT 'done'
      ORDER BY rowid LIMIT 1`).get(key(binding));
    return row && JSON.parse(String(row.body));
  }
  page(binding: MemberBinding, after: number, limit: number) {
    return this.db.prepare("SELECT rowid,body FROM records WHERE kind='calls' AND lane=? AND rowid>? ORDER BY rowid LIMIT ?")
      .all(key(binding), after, limit).map(r => ({ cursor: Number(r.rowid), record: JSON.parse(String(r.body)) as CallRecord }));
  }
  lane(binding: MemberBinding): Lane {
    const lane = this.get("lanes", binding.pairingId, key(binding));
    if (lane && !same(lane.binding, binding)) conflict("Member already bound to another instance");
    return lane ?? { binding, version: 0 };
  }
  save(lane: Lane) { this.put("lanes", key(lane.binding), lane); }
  record(row: RecordRow) {
    const work = !row.removed && (!!row.pending || row.receipt?.state !== "done") ||
      row.receipt?.state === "done" && row.deliveries.some(d => !d.woken);
    this.put("calls", row.callId, row, work);
  }
  remove(pairing: string) {
    this.transaction(() => {
      for (const { body } of this.db.prepare("SELECT body FROM records WHERE pairing=? AND kind='lanes'").all(pairing))
        this.save({ ...JSON.parse(String(body)), removed: true });
      this.db.prepare("UPDATE records SET work=0 WHERE pairing=? AND kind!='calls'").run(pairing);
      for (const row of this.active("calls")) if (row.binding.pairingId === pairing) {
        row.pending = null;
        if (row.receipt?.state !== "done") row.removed = true;
        this.record(row);
      }
    });
  }
}
