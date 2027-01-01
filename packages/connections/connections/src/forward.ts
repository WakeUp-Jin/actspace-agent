import { ForwardOwnership } from "./forward-ownership.js";
import { check, type Caller, type Registry } from "@actspace/host-methods";
import {
  HostError,
  HostRequestError,
  isHostForwardMethod,
  isRecord,
  type HostEvent,
  type HostMethod,
  type HostObservationPosition,
  type ForwardedHostEvent,
} from "@actspace/shared/host-protocol";

type Raw = Readonly<Record<string, unknown>>;
export function pairedRelease(method: HostMethod) {
  if (method === "sessions.observe") return "sessions.unobserve";
  if (method === "host.observe") return "host.unobserve";
  if (method === "spaces.observe") return "spaces.unobserve";
}
export interface Upstream {
  reverseOnly?(host: string): boolean;
  supports(host: string, method: HostMethod): boolean;
  call(host: string, method: HostMethod, params: Raw, scope?: symbol): Promise<unknown>;
  generation(host: string): number | undefined;
  subscribeEvents(f: (host: string, event: HostEvent) => void, scopes: ReadonlySet<symbol>): () => void;
  subscribe(f: () => void): () => void;
}
type Early = { events: HostEvent[]; bytes: number; overflow?: number };
// Reserve a full queue until the downstream reply and output baseline are both ready.
const MAX_OPENING = 8;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_EVENTS = 4096;
type Opening = { count: number; sessions: number; pending: number; buckets: Map<string, Early> };
const earlyKey = (p: HostObservationPosition) => JSON.stringify([p.subscriptionId,p.generation,p.sourceEpoch]);
type Route = {
  release?: Promise<void>;
  scope: symbol;
  releaseSlot?: () => void;
  delay?: number;
  owner: string;
  localKey: string;
  id: string;
  generation: number;
  host: string;
  link: number;
  source: HostObservationPosition;
  sessionId?: string;
  replied: boolean;
  queue: ForwardedHostEvent[];
  bytes: number;
  cursor: number;
  baseline?: { runId: string; revision: number };
  timer?: ReturnType<typeof setTimeout>;
};
function position(p: unknown, host: string): p is HostObservationPosition & { snapshot: Raw } {
  return (
    isRecord(p) &&
    typeof p.subscriptionId === "string" &&
    !!p.subscriptionId &&
    p.sourceHostId === host &&
    typeof p.sourceEpoch === "string" &&
    p.sourceEpoch === p.epoch &&
    Number.isSafeInteger(p.generation) &&
    Number.isSafeInteger(p.cursor) &&
    isRecord(p.snapshot)
  );
}
const key = (host: string, link: number | undefined, p: HostObservationPosition) =>
  JSON.stringify([host, link, p.subscriptionId, p.generation, p.sourceEpoch]);
const localKey = (owner: string, id: string) => JSON.stringify([owner, id]);
/** One upstream subscription per downstream view, including two views of the same session. */
export class Forwarding {
  readonly #ownership: ForwardOwnership;
  readonly #routes = new Map<string, Route>();
  readonly #scopes = new Set<symbol>();
  readonly #opening = new Map<string, Opening>();
  readonly #releasing = new Map<string, Route>();
  readonly #upstream = new Map<string, Route>();
  readonly #owners = new Map<string, { ids: Set<string>; next: number }>();
  readonly #off: (() => void)[];
  #next = 0;
  #closed = false;
  constructor(
    private readonly remote: Upstream,
    private readonly methods: Registry,
    private readonly epoch: string,
  ) {
    this.#ownership = new ForwardOwnership(remote);
    this.#off = [
      remote.subscribeEvents((host, e) => this.#event(host, e), this.#scopes),
      remote.subscribe(() => {
        this.#ownership.cleanup((item) => remote.generation(item.host) !== item.link);
        for (const r of this.#releasing.values()) {
          if (remote.generation(r.host) !== r.link) this.#released(r);
        }
        for (const r of this.#routes.values()) if (remote.generation(r.host) !== r.link) this.#resync(r, "reconnected");
      }),
    ];
  }
  #event(host: string, e: HostEvent) {
    const r = this.#upstream.get(key(host, this.remote.generation(host), e));
    if (!r) {
      // One lookup and at most one copy per delta, independent of the number of pending replies.
      const opening = this.#opening.get(JSON.stringify([host, this.remote.generation(host)]));
      if (!opening?.pending || e.sourceHostId !== host || e.sourceEpoch !== e.epoch || e.value.kind === "hostEvent") return;
      const id = earlyKey(e);
      let bucket = opening.buckets.get(id);
      if (!bucket) {
        // The registry admits only our live observations, one source per reserved slot.
        // Bound stray generations even for upstreams that do not enforce source positions.
        if (opening.buckets.size >= MAX_OPENING * 2) return;
        bucket = { events: [], bytes: 0 };
        opening.buckets.set(id, bucket);
      }
      if (bucket.overflow !== undefined) return;
      const bytes = Buffer.byteLength(JSON.stringify(e));
      if (bucket.bytes + bytes > MAX_BYTES || bucket.events.length >= MAX_EVENTS) {
        bucket.bytes = 0;
        bucket.events = [];
        bucket.overflow = e.cursor;
      } else {
        bucket.bytes += bytes;
        bucket.events.push(e);
      }
      return;
    }
    if (
      e.sourceHostId !== host ||
      this.remote.generation(host) !== r.link ||
      e.sourceEpoch !== r.source.sourceEpoch ||
      e.epoch !== r.source.epoch ||
      e.cursor <= r.cursor ||
      e.value.kind === "hostEvent" ||
      !this.#ownership.accepts(host, r.owner, e.value)
    )
      return;
    r.cursor = e.cursor;
    const event: ForwardedHostEvent = {
      ...e,
      value: e.value,
      epoch: this.epoch,
      subscriptionId: r.id,
      generation: r.generation,
    };
    if (e.value.kind === "resync-required") {
      this.#resync(r, e.value.reason, e.cursor);
      return;
    }
    if (r.replied && !r.baseline) this.#send(r, event);
    else {
      r.bytes += Buffer.byteLength(JSON.stringify(e));
      if (r.bytes > MAX_BYTES || r.queue.length >= MAX_EVENTS) this.#resync(r, "overflow", e.cursor);
      else r.queue.push(event);
    }
  }
  #send(r: Route, event: ForwardedHostEvent) {
    this.methods.publish({ kind: "hostEvent", payload: { hostId: r.host, event } }, r.owner);
  }
  #flush(r: Route) {
    if (!r.replied || r.baseline || !this.#routes.has(r.localKey)) return;
    clearTimeout(r.timer);
    for (const event of r.queue) this.#send(r, event);
    r.bytes = 0;
    r.queue = [];
    r.releaseSlot?.();
    r.releaseSlot = undefined;
  }
  // Reuse the exact upstream cursor. Only a locally generated disconnect has no upstream event.
  #resync(r: Route, reason: "overflow" | "reconnected", cursor = r.cursor) {
    const event: ForwardedHostEvent = {
      subscriptionId: r.id,
      generation: r.generation,
      sourceHostId: r.host,
      sourceEpoch: r.source.sourceEpoch,
      epoch: this.epoch,
      cursor,
      value: { kind: "resync-required", reason },
    };
    if (r.replied) this.#send(r, event);
    else r.queue = [event];
    void this.#drop(r).catch(() => {});
  }
  #released(r: Route) {
    clearTimeout(r.timer);
    this.#releasing.delete(r.localKey);
  }
  async #drop(r: Route) {
    this.#scopes.delete(r.scope);
    r.releaseSlot?.();
    r.releaseSlot = undefined;
    if (r.queue[0]?.value.kind !== "resync-required") r.queue = [];
    if (this.#routes.delete(r.localKey)) {
      this.#upstream.delete(key(r.host, r.link, r.source));
      this.#owners.get(r.owner)?.ids.delete(r.localKey);
    }
    if (r.release) return r.release;
    clearTimeout(r.timer);
    if (this.remote.generation(r.host) !== r.link) return this.#released(r);
    this.#releasing.set(r.localKey, r);
    const release = async () => this.remote.call(r.host, r.sessionId ? "sessions.unobserve" : "host.unobserve", {
      subscriptionId: r.source.subscriptionId,
    });
    r.release = release().then(() => this.#released(r), error => {
      r.release = undefined;
      if (this.#closed || this.remote.generation(r.host) !== r.link) return this.#released(r);
      r.delay = Math.min(30000, (r.delay ?? 125) * 2);
      r.timer = setTimeout(() => { void this.#drop(r).catch(() => {}); }, r.delay).unref();
      throw error;
    });
    return r.release;
  }
  async call(input: Raw, c: Caller) {
    if (c.peer || !c.deviceId || !c.connectionId) throw new HostError("FORBIDDEN", "Client connection required");
    const { hostId, method, params } = input;
    if (
      !check(input, { hostId: "s", method: isHostForwardMethod, params: "o" }) ||
      typeof hostId !== "string" ||
      !isHostForwardMethod(method) ||
      !isRecord(params)
    )
      throw new HostRequestError("Invalid forwarding target");
    const owner = c.connectionId,
      link = this.remote.generation(hostId);
    if (link === undefined && this.remote.reverseOnly?.(hostId))
      throw new HostError("FORBIDDEN", "This pairing does not grant user access to the executing service");
    if (this.#closed || link === undefined) throw new HostError("NOT_FOUND", "Host is offline");
    const stop = pairedRelease(method);
    if (stop && !this.remote.supports(hostId, stop)) throw new HostError("MISSING_CAPABILITY", "缺少撤订能力 " + stop);
    if (method === "sessions.pauseOutput") {
      if (!check(params, { sessionId: "s", subscriptionId: "s", generation: "n", runId: "s" }))
        throw new HostRequestError("Invalid output subscription");
      const r = this.#routes.get(localKey(owner, String(params.subscriptionId)));
      if (!r || r.host !== hostId || r.link !== link || r.generation !== params.generation || r.sessionId !== params.sessionId)
        throw new HostError("FORBIDDEN", "Unknown subscription generation");
      await this.remote.call(hostId, method, { ...params, subscriptionId: r.source.subscriptionId, generation: r.source.generation });
      c.afterReply(() => {
        if (r.baseline?.runId !== params.runId) return;
        r.baseline = undefined;
        this.#flush(r);
      });
      return null;
    }
    if (method === "host.unobserve" || method === "sessions.unobserve") {
      if (!check(params, { subscriptionId: "s", generation: "n" })) throw new HostRequestError("Invalid subscription");
      const local = localKey(owner, String(params.subscriptionId));
      const r = this.#routes.get(local) ?? this.#releasing.get(local);
      if (
        !r ||
        r.owner !== owner ||
        r.host !== hostId ||
        r.generation !== params.generation ||
        r.link !== link ||
        !!r.sessionId !== (method === "sessions.unobserve")
      )
        throw new HostError("FORBIDDEN", "Unknown subscription generation");
      await this.#drop(r);
      return null;
    }
    let owned = this.#owners.get(owner);
    if (!owned) {
      owned = { ids: new Set(), next: 0 };
      this.#owners.set(owner, owned);
      c.onClose(() => {
        for (const id of this.#owners.get(owner)?.ids ?? []) {
          const r = this.#routes.get(id);
          if (r) void this.#drop(r).catch(() => {});
        }
        this.#ownership.cleanup((item) => item.owner === owner);
        this.#owners.delete(owner);
      });
    }
    if (method !== "sessions.observe" && method !== "host.observe") {
      const active = () =>
        !this.#closed && this.#owners.get(owner) === owned && this.remote.generation(hostId) === link;
      const result = await this.#ownership.call({ host: hostId, owner, link }, method, params, active);
      if (!active()) throw new HostError("REVOKED", "Upstream connection changed");
      if (method === "sessions.output" && isRecord(result) && typeof result.next === "number") {
        const next = Array.isArray(result.chunks) && !result.chunks.length && typeof result.revision === "number"
          ? result.revision : result.next;
        const ready = [...this.#routes.values()].filter(
          (r) =>
            r.owner === owner &&
            r.host === hostId &&
            r.link === link &&
            r.sessionId === params.sessionId &&
            r.baseline &&
            r.baseline.runId === params.runId &&
            next >= r.baseline.revision,
        );
        c.afterReply(() => {
          for (const r of ready) {
            r.baseline = undefined;
            this.#flush(r);
          }
        });
      }
      return result;
    }
    if (!check(params, method === "host.observe" ? {} : { sessionId: "s" }))
      throw new HostRequestError("Invalid observation");
    const linkKey = JSON.stringify([hostId, link]);
    const opening: Opening = this.#opening.get(linkKey) ?? { count: 0, sessions: 0, pending: 0, buckets: new Map() };
    const session = method === "sessions.observe";
    // Leave at least one slot for Host observation when sessions are waiting for output.
    if (opening.count >= MAX_OPENING || (session && opening.sessions >= MAX_OPENING - 1))
      throw new HostError("LIMIT_EXCEEDED", "等待观察快照或输出起点的订阅过多，请稍后重试。", true);
    if (session) opening.sessions++;
    opening.pending++;
    opening.count++;
    this.#opening.set(linkKey, opening);
    const scope = Symbol();
    this.#scopes.add(scope);
    const releaseSlot = () => {
      if (session) opening.sessions--;
      if (!--opening.count) this.#opening.delete(linkKey);
    };
    let source: HostObservationPosition & { snapshot: Raw }, pending: Early | undefined;
    try {
      const reply = await this.remote.call(hostId, method, params, scope);
      if (!position(reply, hostId)) throw new HostError("INCOMPATIBLE_PROTOCOL", "Invalid upstream observation");
      if (this.remote.generation(hostId) !== link) throw new HostError("CONFLICT", "Upstream reconnected", true);
      source = reply;
      const bucketKey = earlyKey(source);
      pending = opening.buckets.get(bucketKey);
      opening.buckets.delete(bucketKey);
    } catch (error) {
      this.#scopes.delete(scope);
      releaseSlot();
      throw error;
    } finally {
      if (!--opening.pending) opening.buckets.clear();
    }
    const { snapshot, ...start } = source;
    const id = "forward-" + ++owned.next,
      generation = ++this.#next;
    const r: Route = {
      id,
      localKey: localKey(owner, id),
      generation,
      host: hostId,
      link,
      owner,
      source: start,
      scope,
      releaseSlot,
      cursor: start.cursor,
      replied: false,
      bytes: 0,
      queue: [],
      sessionId: typeof params.sessionId === "string" ? params.sessionId : undefined,
    };
    if (this.#closed || this.#owners.get(owner) !== owned) {
      await this.#drop(r);
      throw new HostError("REVOKED", "Subscription closed");
    }
    const output = snapshot.output;
    if (
      isRecord(output) &&
      typeof output.runId === "string" &&
      typeof output.revision === "number" &&
      output.revision > 0
    ) {
      r.baseline = { runId: output.runId, revision: output.revision };
      r.timer = setTimeout(() => this.#resync(r, "overflow"), 60000).unref();
    }
    owned.ids.add(r.localKey);
    this.#routes.set(r.localKey, r);
    this.#upstream.set(key(hostId, link, start), r);
    if (pending?.overflow !== undefined)
      this.#resync(r, "overflow", Math.max(start.cursor, pending.overflow));
    else for (const event of pending?.events ?? []) {
      if (!this.#routes.has(r.localKey)) break;
      this.#event(hostId, event);
    }
    c.afterReply(() => {
      r.replied = true;
      if (!this.#routes.has(r.localKey) && r.queue[0]?.value.kind === "resync-required" && this.#owners.has(owner))
        this.#send(r, r.queue[0]);
      else this.#flush(r);
    });
    return { ...start, subscriptionId: id, generation, epoch: this.epoch, snapshot };
  }
  async dispose() {
    this.#closed = true;
    this.#opening.clear();
    this.#scopes.clear();
    for (const off of this.#off) off();
    this.#ownership.cleanup(() => true);
    this.#owners.clear();
    await Promise.allSettled([...this.#routes.values(), ...this.#releasing.values()].map((r) => this.#drop(r)));
  }
}
