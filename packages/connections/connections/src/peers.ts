import { check, install, type Caller, type Registry } from "@actspace/host-methods";
import {
  HostError, isHandOperation, isPeerRequest, isRecord, validMode,
  type PeerIdentity, type PeerPolicy, type PeerRequest, type PeerResponse,
} from "@actspace/shared/host-protocol";
import type { Credentials } from "./registry.js";

type State = "online" | "offline" | "policy" | "removed";
type Listener = (peer: PeerIdentity, state: State) => void;
type Handler = (peer: PeerIdentity, request: PeerRequest) => Promise<PeerResponse>;
type Send = (request: PeerRequest) => Promise<unknown>;
type Link = { peer: PeerIdentity; connectionId: string; send: Send; abort: AbortController; watchesTools: boolean };
const policyKey = "peerPolicies";
const validPolicy = (input: unknown): input is PeerPolicy =>
  check(input, { calls: "b", tools: "b", permissionCeiling: validMode });

/** One live route per pairing, in either direction. The pairing survives redials. */
export class PeerLinks {
  readonly #known = new Map<string, PeerIdentity>();
  readonly #links = new Map<string, Link>();
  readonly #policies = new Map<string, PeerPolicy>();
  readonly #listeners = new Set<Listener>();
  #handler?: Handler;
  onToolsChanged?: (peer: PeerIdentity) => void;
  readonly #dispose: (() => void)[];
  constructor(private readonly methods: Registry, private readonly credentials: Credentials) {
    this.#dispose = [
      install(methods, on => {
        on("peer.ready", {}, (_, caller) => this.#accept(caller));
        on("peers.policy", { pairingId: "s" }, p => this.policy(p.pairingId));
        on("peers.setPolicy", { pairingId: "s", policy: validPolicy }, p => this.#update(p.pairingId, p.policy));
      }),
      methods.add("peer.request", 1, async (p, c) => {
        if (!c.peer || !isPeerRequest(p)) throw new HostError("FORBIDDEN", "Invalid peer operation");
        return this.receive(c.peer.pairingId, c.connectionId, p);
      }),
    ];
  }
  async open() {
    const saved = await this.credentials.readConfig(policyKey);
    if (saved !== undefined) {
      if (!isRecord(saved)) throw new Error("Invalid peer policies");
      for (const [id, policy] of Object.entries(saved)) {
        if (!validPolicy(policy)) throw new Error("Invalid peer policy");
        this.#policies.set(id, Object.freeze(policy));
      }
    }
    for (const peer of this.methods.peerDevices?.() ?? []) this.remember(peer);
  }
  localHostId(): string {
    if (!this.methods.hostId) throw new HostError("MISSING_CAPABILITY", "Missing local service identity");
    return this.methods.hostId;
  }
  online() { return Array.from(this.#links.values(), link => link.peer); }
  identity(id: string): PeerIdentity | undefined { return this.#known.get(id); }
  remember(peer: PeerIdentity) {
    const previous = this.#known.get(peer.pairingId);
    if (previous && (previous.hostId !== peer.hostId || previous.direction !== peer.direction))
      throw new HostError("CONFLICT", "Pairing identity changed");
    this.#known.set(peer.pairingId, Object.freeze(peer));
  }
  policy(pairingId: string): PeerPolicy {
    const peer = this.#known.get(pairingId);
    if (!peer) throw new HostError("NOT_FOUND", "Unknown pairing");
    const enabled = peer.direction === "initiator";
    return this.#policies.get(pairingId) ?? { calls: enabled, tools: enabled, permissionCeiling: "default" };
  }
  async #update(id: string, policy: PeerPolicy) {
    const peer = this.#known.get(id);
    if (!peer) throw new HostError("NOT_FOUND", "Unknown pairing");
    const changed = this.policy(id).tools !== policy.tools;
    const next = new Map(this.#policies).set(id, Object.freeze({ ...policy }));
    await this.credentials.writeConfig(policyKey, Object.fromEntries(next));
    this.credentials.afterCommit(() => {
      if (this.#known.has(id)) {
        this.#policies.set(id, next.get(id)!);
        if (changed && this.#links.has(id)) {
          this.#links.get(id)!.watchesTools = false;
          void this.request(id, { method: "hand.changed", params: {} }).catch(() => {});
        }
        this.#emit(peer, "policy");
      }
    });
    return policy;
  }
  subscribe(fn: Listener) {
    this.#listeners.add(fn);
    return () => { this.#listeners.delete(fn); };
  }
  #emit(peer: PeerIdentity, state: State) {
    for (const fn of this.#listeners) {
      try { fn(peer, state); } catch { /* An observer cannot change the connection. */ }
    }
  }
  onRequest(fn: Handler) {
    if (this.#handler) throw new Error("Duplicate service request handler");
    this.#handler = fn;
    return () => { if (this.#handler === fn) this.#handler = undefined; };
  }
  #accept(caller: Caller) {
    const { peer, reverse, connectionId } = caller;
    if (peer?.direction !== "initiator" || !reverse || caller.deviceId !== peer.pairingId)
      throw new HostError("FORBIDDEN", "Service pairing required");
    let closed = false;
    caller.onClose(() => { closed = true; this.disconnect(peer.pairingId, connectionId); });
    caller.afterReply(() => {
      if (!closed) this.connect(peer, connectionId, reverse);
    });
    return null;
  }
  connect(peer: PeerIdentity, connectionId: string, send: Send) {
    this.remember(peer);
    const old = this.#links.get(peer.pairingId);
    if (old?.connectionId === connectionId) return;
    if (old) this.disconnect(peer.pairingId, old.connectionId);
    this.#links.set(peer.pairingId, { peer, connectionId, send, abort: new AbortController(), watchesTools: false });
    if (peer.direction === "acceptor") this.methods.peerHand?.connected(peer.pairingId, true);
    this.#emit(peer, "online");
  }
  disconnect(id: string, connectionId: string) {
    const link = this.#links.get(id);
    if (!link || link.connectionId !== connectionId) return;
    this.#links.delete(id);
    link.abort.abort();
    if (link.peer.direction === "acceptor") this.methods.peerHand?.connected(id, false);
    this.#emit(link.peer, "offline");
  }
  remove(id: string) {
    const peer = this.#known.get(id);
    if (!peer) return;
    const link = this.#links.get(id);
    if (link) this.disconnect(id, link.connectionId);
    this.#known.delete(id);
    this.#policies.delete(id);
    this.#emit(peer, "removed");
  }
  async request(id: string, request: PeerRequest) {
    const link = this.#links.get(id);
    if (!link) throw new HostError("MAINTENANCE", "Peer disconnected", true);
    const response = await link.send(request).catch(error => {
      if (this.#links.get(id) !== link || error?.name === "HostDisconnectedError")
        throw new HostError("MAINTENANCE", "Peer disconnected", true);
      throw error;
    });
    if (this.#links.get(id) !== link) throw new HostError("MAINTENANCE", "Peer changed", true);
    return response;
  }
  toolsChanged() {
    for (const [id, link] of this.#links) {
      if (link.watchesTools && this.policy(id).tools)
        void this.request(id, { method: "hand.changed", params: {} }).catch(() => {});
    }
  }
  async receive(id: string, connectionId: string, request: PeerRequest) {
    const link = this.#links.get(id);
    if (!link || link.connectionId !== connectionId) throw new HostError("MAINTENANCE", "Peer disconnected", true);
    if (isHandOperation(request)) {
      if (request.method === "hand.changed") {
        this.onToolsChanged?.(link.peer);
        return null;
      }
      if (link.peer.direction !== "acceptor") throw new HostError("FORBIDDEN", "Use direct tool RPC");
      if (!this.methods.peerHand) throw new HostError("MISSING_CAPABILITY", "Hand unavailable");
      if (request.method === "hand.tools") {
        if (!this.policy(id).tools) throw new HostError("FORBIDDEN", "Tool sharing disabled");
        // The first snapshot may already be obsolete by the time its lease is released.
        link.watchesTools = true;
      }
      const result = await this.methods.peerHand.dispatch(link.peer, request, link.abort.signal);
      if (request.method === "hand.tools" && !this.policy(id).tools)
        throw new HostError("FORBIDDEN", "Tool sharing disabled");
      return result;
    }
    if (!this.#handler) throw new HostError("MISSING_CAPABILITY", "No service request handler");
    return this.#handler(link.peer, request);
  }
  dispose() {
    for (const stop of this.#dispose) stop();
    for (const [id, link] of this.#links) this.disconnect(id, link.connectionId);
    this.#listeners.clear();
    this.#handler = undefined;
  }
}
