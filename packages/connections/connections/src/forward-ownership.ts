import { check } from "@actspace/host-methods";
import {
  HostError,
  HostRequestError,
  isRecord,
  type HostEvent,
  type HostForwardMethod,
} from "@actspace/shared/host-protocol";
import type { Upstream } from "./forward.js";

type Raw = Readonly<Record<string, unknown>>;
type Lease = { owner: string; host: string; link: number };
type Write = Lease & { writeId: string; timer: ReturnType<typeof setTimeout> };
const submission = (host: string, session: unknown, id: unknown) => JSON.stringify([host, session, id]);
type Watch = {
  members: Map<string, Lease>;
  stop: "agents.watch" | "spaces.watchList" | "spaces.unobserve";
  params: Raw;
};
const watchKey = (host: string, method: string, spaceId?: string) => JSON.stringify([host, method, spaceId]);

/** Keep retrying an idempotent unsubscribe only while its original wire still owns it. */
export async function releaseWatch(current: () => boolean, send: () => Promise<unknown>, delay = 250): Promise<unknown> {
  if (!current()) return;
  const retry = () => setTimeout(() => {
    void releaseWatch(current, send, Math.min(delay * 2, 30000)).catch(() => {});
  }, delay).unref();
  try {
    const result = await send();
    if (isRecord(result) && result.ok === false) retry();
    return result;
  } catch (error) {
    retry();
    throw error;
  }
}

/** Upstream sees one device and one wire. Retain the actual connection owner at the entry. */
export class ForwardOwnership {
  readonly #writes = new Map<string, Write>();
  readonly #speech = new Map<string, Lease>();
  readonly #uploads = new Map<string, Lease>();
  readonly #watches = new Map<string, Watch>();
  readonly #watchRequests = new Map<string, Promise<unknown>>();
  constructor(private readonly remote: Pick<Upstream, "generation" | "call" | "subscribe" | "subscribeEvents">) {}

  accepts(host: string, owner: string, event: HostEvent["value"]) {
    switch (event.kind) {
      case "agentsChanged":
        return this.#watches.get(watchKey(host, "agents.watch"))?.members.has(owner) === true;
      case "spacesChanged":
        return this.#watches.get(watchKey(host, "spaces.watchList"))?.members.has(owner) === true;
      case "spaceChanged":
        return this.#watches.get(watchKey(host, "spaces.observe", event.payload.spaceId))?.members.has(owner) === true;
      case "hostModelProgress":
      case "hostPairingProgress":
      case "hostEvent":
        return false;
      case "hostUploadProgress":
        return (
          this.#uploads.get(submission(host, event.payload.sessionId, event.payload.submissionId))?.owner === owner
        );
      case "speechReady":
        return this.#speech.get(host)?.owner === owner;
      case "englishLearningStateChanged":
        this.#settled(host, event.payload);
        return true;
      default:
        return true;
    }
  }
  #settled(host: string, p: unknown) {
    if (
      isRecord(p) &&
      p.enabled === false &&
      p.queuedSegments === 0 &&
      p.speechStatus !== "playing" &&
      p.speechStatus !== "synthesizing"
    )
      this.#speech.delete(host);
  }
  #remove(id: string) {
    clearTimeout(this.#writes.get(id)?.timer);
    this.#writes.delete(id);
  }
  // Different owners share one upstream listener. A new owner must wait for
  // any in-flight unsubscribe, including cleanup after a client disconnect.
  #orderedWatch(lease: Lease, watch: string, send: () => Promise<unknown>) {
    const key = JSON.stringify([lease.link, watch]);
    const previous = this.#watchRequests.get(key);
    const start = async () => {
      if (this.remote.generation(lease.host) !== lease.link) throw new HostError("REVOKED", "Upstream connection changed");
      return send();
    };
    const current = previous ? previous.then(start, start) : start();
    this.#watchRequests.set(key, current);
    return current.finally(() => {
      if (this.#watchRequests.get(key) === current) this.#watchRequests.delete(key);
    });
  }
  async #release(lease: Lease, method: HostForwardMethod, params: Raw, watch?: string): Promise<unknown> {
    const current = () => this.remote.generation(lease.host) === lease.link;
    const send = () => this.remote.call(lease.host, method, params);
    if (watch) return releaseWatch(() => current() && !this.#watches.has(watch), () => this.#orderedWatch(lease, watch, send));
    if (current()) return send();
  }
  cleanup(matches: (lease: Lease) => boolean) {
    for (const [key, watch] of this.#watches) {
      for (const [owner, lease] of watch.members) {
        if (!matches(lease)) continue;
        watch.members.delete(owner);
        if (!watch.members.size) {
          this.#watches.delete(key);
          void this.#release(lease, watch.stop, watch.params, key).catch(() => {});
        }
      }
    }
    for (const [key, item] of this.#writes)
      if (matches(item)) {
        this.#remove(key);
        void this.#release(item, "workspaces.abortMarkdownWrite", { writeId: item.writeId }).catch(() => {});
      }
    for (const [host, item] of this.#speech)
      if (matches(item)) {
        this.#speech.delete(host);
        void this.#release(item, "englishLearning.setTarget", { enabled: false, sessionId: null }).catch(() => {});
      }
    for (const [id, item] of this.#uploads) if (matches(item)) this.#uploads.delete(id);
  }
  async call(lease: Lease, method: HostForwardMethod, p: Raw, active: () => boolean) {
    const { host, owner } = lease;
    const run = () => this.remote.call(host, method, p);
    // The destination keys these watches by connection. Each caller needs a fresh
    // snapshot, but only the last caller may disable the shared upstream listener.
    if (
      method === "agents.watch" ||
      method === "spaces.watchList" ||
      method === "spaces.observe" ||
      method === "spaces.unobserve"
    ) {
      const list = method === "agents.watch" || method === "spaces.watchList";
      if (!check(p, list ? { enabled: "b" } : { spaceId: "s" })) throw new HostRequestError("Invalid watch parameters");
      const key = list ? watchKey(host, method) : watchKey(host, "spaces.observe", String(p.spaceId));
      const watch = this.#watches.get(key) ?? {
        members: new Map<string, Lease>(),
        stop: list ? method : "spaces.unobserve",
        params: list ? { enabled: false } : p,
      };
      if (method === "spaces.unobserve" || p.enabled === false) {
        if (!watch.members.delete(owner) || watch.members.size) return { ok: true, value: list ? [] : undefined };
        this.#watches.delete(key);
        return this.#release(lease, watch.stop, watch.params, key);
      }
      const previous = watch.members.get(owner);
      this.#watches.set(key, watch);
      watch.members.set(owner, lease);
      let subscribed = false;
      try {
        const result = await this.#orderedWatch(lease, key, run);
        subscribed = isRecord(result) && result.ok === true && result.value != null;
        return result;
      } finally {
        if (!subscribed && watch.members.get(owner) === lease) {
          if (previous) watch.members.set(owner, previous);
          else {
            watch.members.delete(owner);
            if (!watch.members.size) {
              this.#watches.delete(key);
              void this.#release(lease, watch.stop, watch.params, key).catch(() => {});
            }
          }
        } else if (subscribed && !this.#watches.has(key)) {
          // The connection closed while the destination was still taking its snapshot.
          void this.#release(lease, watch.stop, watch.params, key).catch(() => {});
        }
      }
    }
    if (method === "workspaces.beginMarkdownWrite") {
      const result = await run();
      if (!isRecord(result) || typeof result.writeId !== "string")
        throw new HostError("INCOMPATIBLE_PROTOCOL", "Missing write ID");
      const writeId = result.writeId;
      if (!active()) {
        void this.#release(lease, "workspaces.abortMarkdownWrite", { writeId }).catch(() => {});
        throw new HostError("REVOKED", "Connection closed");
      }
      const id = JSON.stringify([host, writeId]);
      this.#writes.set(id, { ...lease, writeId, timer: setTimeout(() => this.#remove(id), 120000).unref() });
      return result;
    }
    if (
      method === "workspaces.writeMarkdownChunk" ||
      method === "workspaces.abortMarkdownWrite" ||
      (method === "workspaces.writeMarkdownFile" && p.writeId !== undefined)
    ) {
      const id = JSON.stringify([host, p.writeId]);
      if (this.#writes.get(id)?.owner !== owner) throw new HostError("FORBIDDEN", "Unknown Markdown write");
      const result = await run();
      if (method !== "workspaces.writeMarkdownChunk") this.#remove(id);
      return result;
    }
    if (method === "tasks.submit" && Array.isArray(p.uploadIds) && p.uploadIds.length) {
      const id = submission(host, p.sessionId, p.submissionId);
      if (this.#uploads.has(id)) throw new HostError("CONFLICT", "Submission in progress", true);
      this.#uploads.set(id, lease);
      try {
        return await run();
      } finally {
        if (this.#uploads.get(id) === lease) this.#uploads.delete(id);
      }
    }
    if (method.startsWith("englishLearning.") && method !== "englishLearning.getState") {
      const current = this.#speech.get(host);
      if (current && current.owner !== owner) throw new HostError("CONFLICT", "另一台设备正在使用朗读");
      if (!current && (method === "englishLearning.readSpeech" || method === "englishLearning.finishSpeech"))
        throw new HostError("FORBIDDEN", "Unknown speech clip");
      if (!current) this.#speech.set(host, lease);
      try {
        const state = await run();
        if (this.#speech.get(host) === (current ?? lease)) this.#settled(host, state);
        return state;
      } catch (error) {
        if (this.#speech.get(host) === lease) this.#speech.delete(host);
        throw error;
      }
    }
    return run();
  }
}
