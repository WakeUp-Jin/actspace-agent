import { createHash } from "node:crypto";
import type { PeerLinks } from "./peers.js";
import { HostError, isHandOperation } from "@actspace/shared/host-protocol";
import type { HostResult, PeerIdentity } from "@actspace/shared/host-protocol";
type RemoteHandView = HostResult<"hosts.handList">[number];
import type { HandToolsResult, HostDescribeResult, HostEvent } from "@actspace/shared/host-protocol";

import { availableTools, type RemoteHandPorts, type RemoteHandServer } from "@actspace/tool-remote-hand";
import type { RemoteHostRegistry } from "./registry.js";

type ReverseState = {
  server?: RemoteHandServer;
  online: boolean;
  reading?: { changed: boolean };
  retry?: NodeJS.Timeout;
};

type HostState = {
  describe?: HostDescribeResult;
  tools?: HandToolsResult;
  toolsState: RemoteHandView["toolsState"];
  /** Bumped on every load and on every reconnect; a result for an older load is dropped. */
  load: number;
  reading?: { load: number; changed: boolean };
  /** How many `host.describe` results have been stored; a model change waits for it to grow after the restart. */
  described: number;
  wasConnected: boolean;
};

/** One catalog per pairing, shared across all instances. No schema or registry changes on reconnect. */
export class RemoteHandDirectory {
  readonly #reverse = new Map<string, ReverseState>();
  constructor(private readonly peers: PeerLinks) {}
  readonly #hosts = new Map<string, HostState>();
  readonly #listeners = new Set<() => void>();
  /** Spaces in which a server is a hand-mode member; the Space side fills it (`HandSpaces`). */
  #handSpaces: (pairingId: string) => readonly string[] = () => [];
  #registry: RemoteHostRegistry | undefined;
  #detach: (() => void) | undefined;

  attach(registry: RemoteHostRegistry): void {
    this.#detach?.();
    this.#registry = registry;
    const stopChanges = registry.subscribe(() => this.#onConnections());
    const stopEvents = registry.subscribeEvents((hostId, event) => this.#onEvent(hostId, event));
    const stopPeers = this.peers.subscribe((peer, state) => {
      if (peer.direction !== "initiator" || state === "policy") return;
      const id = peer.pairingId;
      if (state === "online") void this.#loadReverse(peer);
      else {
        const row = this.#reverse.get(id);
        if (row) {
          row.online = false;
          delete row.reading;
          clearTimeout(row.retry);
          delete row.retry;
        }
        if (state === "removed") this.#reverse.delete(id);
      }
      this.#notify();
    });
    this.peers.onToolsChanged = peer => {
      if (peer.direction === "acceptor") return this.refresh(peer.hostId);
      const row = this.#reverse.get(peer.pairingId);
      if (row?.reading) row.reading.changed = true;
      else void this.#loadReverse(peer);
    };
    this.#detach = () => {
      stopChanges(); stopEvents(); stopPeers(); delete this.peers.onToolsChanged;
      for (const row of this.#reverse.values()) clearTimeout(row.retry);
      this.#reverse.clear();
    };
    this.#onConnections();
  }

  dispose(): void { this.#detach?.(); this.#detach = undefined; this.#registry = undefined; this.#listeners.clear(); }

  async #loadReverse(peer: PeerIdentity, retryMs = 1_000) {
    const { pairingId, hostId } = peer;
    const row: ReverseState = this.#reverse.get(pairingId) ?? { online: true };
    this.#reverse.set(pairingId, row);
    clearTimeout(row.retry);
    delete row.retry;
    row.online = true;
    // A reconnect replaces the read token. Notifications on the same link only request a recheck.
    const read = { changed: false };
    row.reading = read;
    if (row.server) row.server = { ...row.server, sharing: false, tools: [] };
    this.#notify();
    let tools: HandToolsResult | undefined;
    let retry: boolean;
    do {
      retry = false;
      read.changed = false;
      try {
        tools = await this.peers.request(pairingId, { method: "hand.tools", params: {} }) as HandToolsResult;
      } catch (error) {
        // Disabled sharing has its own change notification. A lost reply may be the last one.
        retry = !(error instanceof HostError && (error.kind === "FORBIDDEN" || error.kind === "MISSING_CAPABILITY"));
        tools = undefined;
      }
      if (row.reading !== read || this.#reverse.get(pairingId) !== row) return;
    } while (read.changed);
    delete row.reading;
    if (tools?.hostName && tools.platform) {
      row.server = serverOf(hostId, pairingId, tools.hostName, true, true, tools.platform, tools, []);
    } else if (retry) {
      row.retry = setTimeout(() => {
        if (row.online && this.#reverse.get(pairingId) === row) void this.#loadReverse(peer, Math.min(retryMs * 2, 30_000));
      }, retryMs);
      row.retry.unref();
    }
    this.#notify();
  }

  /** The last `host.describe` of a server, kept across disconnects; undefined before the first read. */
  describe(hostId: string): HostDescribeResult | undefined { return this.#hosts.get(hostId)?.describe; }

  /** Tells the directory which Spaces use a server as a hand, and announces a change in them. */
  setHandSpaces(provider: (pairingId: string) => readonly string[]): void { this.#handSpaces = provider; }
  touch(): void { this.#notify(); }

  /** How many times `host.describe` has been (re)read for this server; 0 when unknown. */
  describedCount(hostId: string): number { return this.#hosts.get(hostId)?.described ?? 0; }

  subscribe(listener: () => void): () => void { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }

  #notify(): void { for (const listener of [...this.#listeners]) { try { listener(); } catch { /* observer */ } } }

  #state(hostId: string): HostState {
    let state = this.#hosts.get(hostId);
    if (state === undefined) { state = { toolsState: "none", load: 0, described: 0, wasConnected: false }; this.#hosts.set(hostId, state); }
    return state;
  }

  #onConnections(): void {
    const registry = this.#registry;
    if (registry === undefined) return;
    const present = new Set<string>();
    for (const connection of registry.list()) {
      if (!connection.hostId) continue;
      present.add(connection.hostId);
      const state = this.#state(connection.hostId);
      const connected = connection.state === "connected";
      if (connected && !state.wasConnected) void this.#loadHost(connection.hostId);
      if (!connected && state.wasConnected) state.load++;
      state.wasConnected = connected;
    }
    for (const hostId of [...this.#hosts.keys()]) if (!present.has(hostId)) { this.#hosts.get(hostId)!.load++; this.#hosts.delete(hostId); }
    this.#notify();
  }

  #onEvent(hostId: string, event: HostEvent): void {
    const { value } = event;
    if (value.kind === "settingsChanged" && value.payload.changedNamespaces.includes("models")) {
      void this.#loadHost(hostId);
      return;
    }
    if (value.kind !== "hand-tools-changed") return;
    const state = this.#hosts.get(hostId);
    if (!state) return;
    // A slow reply may contain B even when both the cached and announced digests are A.
    if (state.reading?.load === state.load) {
      state.reading.changed = true;
      return;
    }
    if (state.tools?.digest !== value.digest) this.refresh(hostId);
  }

  refresh(hostId: string) {
    const state = this.#hosts.get(hostId);
    if (!state?.describe?.capabilities.hand) return;
    delete state.tools;
    state.toolsState = "loading";
    this.#notify();
    void this.#loadTools(hostId, state, ++state.load);
  }

  /** Refresh the description on connect, reconnect and live model changes. */
  async #loadHost(hostId: string): Promise<void> {
    const registry = this.#registry;
    const state = this.#hosts.get(hostId);
    if (registry === undefined || state === undefined) return;
    const load = ++state.load;
    state.toolsState = state.tools === undefined ? "loading" : state.toolsState;
    this.#notify();
    try {
      const describe = await registry.call(hostId, "host.describe", {}) as HostDescribeResult;
      if (state.load !== load || this.#hosts.get(hostId) !== state) return;
      state.describe = describe; state.described++;
    } catch {
      if (state.load !== load) return;
      state.toolsState = "error"; this.#notify(); return;
    }
    if (state.describe?.capabilities.hand !== true) { state.toolsState = "none"; delete state.tools; this.#notify(); return; }
    this.#notify();
    await this.#loadTools(hostId, state, load);
  }

  async #loadTools(hostId: string, state: HostState, expected = state.load): Promise<void> {
    const registry = this.#registry;
    if (!registry) return;
    while (state.load === expected && this.#hosts.get(hostId) === state && this.#registry === registry) {
      const read = { load: expected, changed: false };
      state.reading = read;
      let tools: HandToolsResult | undefined;
      try { tools = await registry.call(hostId, "hand.tools", {}) as HandToolsResult; }
      catch { /* A notification during a failed read still requires a fresh read. */ }
      if (state.reading !== read) return;
      delete state.reading;
      if (read.changed) continue;
      if (state.load !== expected || this.#hosts.get(hostId) !== state || this.#registry !== registry) return;
      if (tools) state.tools = tools;
      else delete state.tools;
      state.toolsState = tools ? "ready" : "error";
      this.#notify();
      return;
    }
  }

  /** The user's switch, or the default: a hand is used by this machine, a full Agent is not. */
  #enabled(hostId: string, preference: boolean | undefined): boolean {
    return preference ?? this.#hosts.get(hostId)?.describe?.role === "hand";
  }

  views(): RemoteHandView[] {
    const registry = this.#registry;
    if (registry === undefined) return [];
    const prefs = new Map(registry.handPrefs().map(item => [item.id, item]));
    return registry.list().map((connection): RemoteHandView => {
      const state = this.#hosts.get(connection.hostId);
      const pref = prefs.get(connection.id);
      const describe = state?.describe;
      return {
        connectionId: connection.id, hostId: connection.hostId, name: connection.name,
        role: describe?.role ?? null,
        hand: describe?.capabilities.hand === true,
        enabled: describe?.capabilities.hand === true && this.#enabled(connection.hostId, pref?.handEnabled),
        prefix: "", // Fixed bridge shape. No tool-name prefix.
        toolsState: state?.toolsState ?? "none",
        tools: (state?.tools ? availableTools(state.tools) : []).map(({ name }) => ({ name, proxyName: name, status: "ok" })),
        sandbox: state?.tools?.sandbox ?? null,
        canSetModel: this.#registry?.supports(connection.hostId,"modelConnections.create") === true,
        modelCount: describe?.models.length ?? 0,
        firstModel: describe?.models[0]?.name ?? null,
      };
    });
  }

  /** The Host port's data: servers that answer `hand.*` and whose tool list has been read at least once. */
  servers(): readonly RemoteHandServer[] {
    const registry = this.#registry;
    if (registry === undefined) return [];
    const prefs = new Map(registry.handPrefs().map(item => [item.id, item]));
    const servers: RemoteHandServer[] = [];
    for (const connection of registry.list()) {
      const state = this.#hosts.get(connection.hostId);
      const pref = prefs.get(connection.id);
      if (!state?.describe?.capabilities.hand || !pref || connection.state === "revoked") continue;
      servers.push(serverOf(connection.hostId, connection.id, connection.name, connection.state === "connected",
        this.#enabled(connection.hostId, pref.handEnabled), state.describe.platform, state.tools, this.#handSpaces(connection.id)));
    }
    for (const [id, row] of this.#reverse) {
      if (row.server) servers.push({ ...row.server, online: row.online, handSpaces: this.#handSpaces(id) });
    }
    return servers;
  }

  ports(): RemoteHandPorts {
    return {
      list: () => this.servers(),
      subscribe: listener => this.subscribe(listener),
      call: async (pairingId, method, params) => {
        const peer = this.peers.identity(pairingId);
        const request = { method, params };
        if (!peer || !this.#registry || !isHandOperation(request)) throw new Error("Hand pairing unavailable");
        if (peer.direction === "initiator") return this.peers.request(pairingId, request);
        if (!this.#registry.list().some(c => c.id === pairingId && c.hostId === peer.hostId))
          throw new Error("Hand pairing changed");
        return this.#registry.call(peer.hostId, method, params);
      },
    };
  }
}

function serverOf(serverId: string, pairingId: string, serverName: string, online: boolean, enabled: boolean,
  platform: RemoteHandServer["platform"], tools: HandToolsResult | undefined, handSpaces: readonly string[]): RemoteHandServer {
  return {
    serverId, pairingId, serverName, shortId: "srv-" + createHash("sha256").update(serverId).digest("hex").slice(0, 12),
    online, enabled, handSpaces, platform, sharing: !!tools,
    workspaceRoot: tools?.workspaceRoot ?? "", sandbox: tools?.sandbox ?? false, digest: tools?.digest ?? "", tools: tools?.tools ?? [],
  };
}
