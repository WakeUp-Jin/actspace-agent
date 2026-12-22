import type { SessionEventCandidateV1, SessionEventEnvelopeV1, SessionSurfaceView } from "@actspace/session-journal";
import { isSelectedSkillSupplement as isSelectedSkills } from "@actspace/shared";
import { surfaceNode, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { ContextRequest, ContextSupplement } from "./types.js";
import { CONTEXT_OWNER, SUPPLEMENT_EVENT, type SupplementOperation } from "./codec.js";

export interface ContextSession {
  /** `lineage` tells a copied Session (fork, side chat, forked subagent) from the one it was copied from. */
  readonly header: { readonly sessionId: string; readonly lineage?: { readonly origin: string } | null };
  readonly lastSeq: number;
  /** Null means ephemeral; undefined means the adapter cannot expose a barrier. */
  readonly durableSeq?: number | null;
  readonly journal: { readonly events: readonly SessionEventEnvelopeV1[]; readonly surface: SessionSurfaceView;
    readonly toolImages?: import("@actspace/session-journal").SessionJournal["toolImages"];
    readonly readEvents?: (start?: number, end?: number) => readonly SessionEventEnvelopeV1[];
    readonly iterateEvents?: (start?: number, end?: number) => IterableIterator<SessionEventEnvelopeV1>;
    readonly latestEvent?: (type: string, before?: number) => SessionEventEnvelopeV1 | undefined;
  };
  append(event: SessionEventCandidateV1): Promise<SessionEventEnvelopeV1>;
  flush(throughSeq?: number): Promise<unknown>;
}
type Stored = Extract<SupplementOperation, { op: "add" }> & ContextSupplement & { binding?: { requestId: string; stepId: string } };

/** Compatibility adapters use arrays; production iterates bounded file/memory pages. */
export function* contextEvents(session: ContextSession, start = 0, end = session.lastSeq + 1): IterableIterator<SessionEventEnvelopeV1> {
  if (session.journal.iterateEvents) yield* session.journal.iterateEvents(start, end);
  else yield* session.journal.events.slice(start, end);
}
export function latestContextEvent(session: ContextSession, type: string, before = session.lastSeq): SessionEventEnvelopeV1 | undefined {
  if (session.journal.latestEvent) return session.journal.latestEvent(type, before);
  return session.journal.events.slice(0, before + 1).reverse().find(event => event.type === type);
}
export { isSelectedSkills };
type Projection = {
  seq: number; values: Stored[]; tailSeq: number; turnRun?: string;
  pending: Map<number, SessionEventEnvelopeV1>;
  selected: Map<number, NonNullable<ContextSupplement["replayUser"]>>;
};
const projections = new WeakMap<ContextSession, Projection>();
function project(session: ContextSession): Stored[] {
  const prior = projections.get(session);
  if (prior?.seq === session.lastSeq) return prior.values;
  // Track the input incrementally. Task claims can precede turn/start, direct inputs follow it.
  let { turnRun, tailSeq } = prior ?? { tailSeq: -1 };
  const pending = prior?.pending ?? new Map<number, SessionEventEnvelopeV1>();
  const selected = prior?.selected ?? new Map<number, NonNullable<ContextSupplement["replayUser"]>>();
  let values = prior?.values ?? [];
  for (const event of contextEvents(session, (prior?.seq ?? -1) + 1)) {
    if (event.surface?.kind === "append") tailSeq = event.seq;
    if (event.type === "user/message") pending.set(event.seq, event);
    if (event.type === "step/end") pending.clear();
    if (event.type === "turn/start") {
      const data = event.data as { agentRunId?: string; turnId: string };
      turnRun = data.agentRunId;
      // Only a synthetic fork closure can leave replay pairs across a Turn boundary.
      values = values.map(value => value.replayUser ? { ...value, turnId: data.turnId } : value);
    }
    if (event.type === "turn/end") {
      if ((event.data as { reason?: string }).reason !== "forked") values = values.filter(value => !value.replayUser);
      selected.clear();
      pending.clear();
      turnRun = undefined;
    }
    if (event.surface?.kind === "replace") {
      const removed = new Set(event.surface.sourceEventSeqs);
      if (removed.has(tailSeq)) tailSeq = event.seq;
      for (const seq of pending.keys()) if (removed.has(seq)) pending.delete(seq);
      // Re-anchor each compacted input with its own original body, without another usage event.
      values = values.flatMap(value => {
        if (!isSelectedSkills(value) || !removed.has(value.afterEventSeq)) return [value];
        const replayUser = value.replayUser ?? selected.get(value.afterEventSeq);
        return replayUser ? [{ ...value, afterEventSeq: tailSeq, replayUser, lifetime: "turn" as const }] : [];
      });
    }
    if (event.type !== SUPPLEMENT_EVENT) continue;
    const data = event.data as unknown as SupplementOperation;
    if (data.op === "add") {
      if (isSelectedSkills(data)) {
        const user = pending.get(data.afterEventSeq);
        const node = user && surfaceNode(user);
        if (node?.kind === "user") selected.set(data.afterEventSeq, node);
        pending.delete(data.afterEventSeq);
      }
      values.push({ ...data, sourceEventSeq: event.seq });
    }
    if (data.op === "remove") values = values.filter(value => value.id !== data.id || value.owner !== data.owner);
    if (data.op === "bind") values = values.map(value => value.id === data.id && value.owner === data.owner && value.lifetime === "request" ? { ...value, binding: { requestId: data.requestId, stepId: data.stepId } } : value);
  }
  // Keep visible versions and the latest persistent version for reanchoring.
  const persistent = new Map<string, Stored>();
  for (const value of values) if (value.lifetime === "persistent") persistent.set(`${value.owner}\0${value.id}`, value);
  values = values.filter(value => retained(value, session) || persistent.get(`${value.owner}\0${value.id}`) === value);
  projections.set(session, { seq: session.lastSeq, values, pending, selected, turnRun, tailSeq });
  return values;
}
function retained(value: Stored, session: ContextSession): boolean {
  // The incremental projection handles message-bound bodies on replacement and turn/end.
  if (isSelectedSkills(value)) return true;
  if (value.afterEventSeq === -1) return session.journal.surface.entries.length === 0;
  // The newest source seq identifies the append/replace event, not its shadowed ancestors.
  return session.journal.surface.entries.some(entry => entry.sourceEventSeqs.reduce((latest, seq) => Math.max(latest, seq), -1) === value.afterEventSeq);
}

function available(value: Stored, request: ContextRequest): boolean {
  if (value.lifetime === "persistent") return true;
  if (value.turnId !== request.turnId) return false;
  return value.lifetime !== "request" || value.binding === undefined || value.binding.stepId === request.stepId;
}

export class ContextSupplements {
  constructor(private readonly session: ContextSession) {}

  pendingUserMessages() {
    project(this.session);
    const { pending, turnRun } = projections.get(this.session)!;
    return [...pending.values()].flatMap(event => {
      const { agentRunId, selectedSkillIds } = event.data as { agentRunId?: string; selectedSkillIds?: string[] };
      if (turnRun && agentRunId !== turnRun) return [];
      return [{ seq: event.seq, ...(Array.isArray(selectedSkillIds) ? { selectedSkillIds } : {}) }];
    });
  }

  pendingUserMessage(_turnId?: string): number | null {
    return this.pendingUserMessages().at(-1)?.seq ?? null;
  }

  async put(input: Extract<SupplementOperation, { op: "add" }>): Promise<void> {
    const latest = project(this.session).filter(value => value.id === input.id && value.owner === input.owner).at(-1);
    if (latest && isSelectedSkills(input)) return;
    if (latest && latest.text === input.text && latest.lifetime === input.lifetime && latest.turnId === input.turnId && retained(latest, this.session)) return;
    await this.append(input);
  }
  async remove(owner: string, id: string): Promise<void> {
    if (!project(this.session).some(value => value.id === id && value.owner === owner)) return;
    await this.append({ op: "remove", owner, id });
  }
  /** Reanchor only the latest surviving persistent version after a Surface replacement. */
  async refresh(owners: ReadonlySet<string>): Promise<void> {
    const latest = new Map<string, Stored>();
    for (const value of project(this.session)) latest.set(`${value.owner}\0${value.id}`, value);
    for (const value of latest.values()) if (value.lifetime === "persistent" && owners.has(value.owner) && !retained(value, this.session)) {
      await this.append({ op: "add", id: value.id, owner: value.owner, text: value.text, lifetime: "persistent", afterEventSeq: this.tailAnchor() });
    }
  }
  get(request: ContextRequest, owners: ReadonlySet<string>): readonly ContextSupplement[] {
    return project(this.session).filter(value => owners.has(value.owner) && available(value, request) && retained(value, this.session)).map(value => ({
      id: value.id, owner: value.owner, sourceEventSeq: value.sourceEventSeq, afterEventSeq: value.afterEventSeq, text: value.text,
      ...(value.replayUser ? { replayUser: value.replayUser } : {}),
    }));
  }
  /** Called only after prepare succeeds, before the existing dispatch checkpoint. */
  async bind(request: ContextRequest, visible?: readonly ContextSupplement[]): Promise<void> {
    if (!request.stepId) return;
    for (const value of project(this.session)) if (value.lifetime === "request" && !value.binding && available(value, request) && (visible === undefined || visible.some(item => item.owner === value.owner && item.id === value.id))) {
      await this.append({ op: "bind", owner: value.owner, id: value.id, requestId: request.requestId, stepId: request.stepId });
    }
  }
  tailAnchor(): number {
    const last = this.session.journal.surface.entries.at(-1);
    if (!last) return -1;
    // Choose the actual append/replace event, never a shadowed source sequence.
    return last.sourceEventSeqs.reduce((latest, seq) => Math.max(latest, seq), -1);
  }
  private async append(data: SupplementOperation): Promise<void> {
    await this.session.append({ type: SUPPLEMENT_EVENT, eventVersion: 1, source: { ownerPluginId: CONTEXT_OWNER }, data: data as unknown as RuntimeJsonValue, surface: null });
  }
}
