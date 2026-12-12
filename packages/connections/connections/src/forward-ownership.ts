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

/** Upstream sees one device and one wire. Retain the actual connection owner at the entry. */
export class ForwardOwnership {
  readonly #writes = new Map<string, Write>();
  readonly #speech = new Map<string, Lease>();
  readonly #uploads = new Map<string, Lease>();
  readonly #watches = new Map<string, Watch>();
  constructor(private readonly remote: Upstream) {}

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
      case "desk-calls":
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
  #release(lease: Lease, method: HostForwardMethod, params: Raw) {
    if (this.remote.generation(lease.host) === lease.link)
      void this.remote.call(lease.host, method, params).catch(() => {});
  }
  cleanup(matches: (lease: Lease) => boolean) {
    for (const [key, watch] of this.#watches) {
      for (const [owner, lease] of watch.members) {
        if (!matches(lease)) continue;
        watch.members.delete(owner);
        if (!watch.members.size) {
          this.#watches.delete(key);
          this.#release(lease, watch.stop, watch.params);
        }
      }
    }
    for (const [key, item] of this.#writes)
      if (matches(item)) {
        this.#remove(key);
        this.#release(item, "workspaces.abortMarkdownWrite", { writeId: item.writeId });
      }
    for (const [host, item] of this.#speech)
      if (matches(item)) {
        this.#speech.delete(host);
        this.#release(item, "englishLearning.setTarget", { enabled: false, sessionId: null });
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
        return run();
      }
      const previous = watch.members.get(owner);
      this.#watches.set(key, watch);
      watch.members.set(owner, lease);
      let subscribed = false;
      try {
        const result = await run();
        subscribed = isRecord(result) && result.ok === true && result.value != null;
        return result;
      } finally {
        if (!subscribed && watch.members.get(owner) === lease) {
          if (previous) watch.members.set(owner, previous);
          else {
            watch.members.delete(owner);
            if (!watch.members.size) {
              this.#watches.delete(key);
              this.#release(lease, watch.stop, watch.params);
            }
          }
        } else if (subscribed && !this.#watches.has(key)) {
          // The connection closed while the destination was still taking its snapshot.
          this.#release(lease, watch.stop, watch.params);
        }
      }
    }
    if (method === "workspaces.beginMarkdownWrite") {
      const result = await run();
      if (!isRecord(result) || typeof result.writeId !== "string")
        throw new HostError("INCOMPATIBLE_PROTOCOL", "Missing write ID");
      const writeId = result.writeId;
      if (!active()) {
        this.#release(lease, "workspaces.abortMarkdownWrite", { writeId });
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
