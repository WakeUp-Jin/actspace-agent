import type { HostResult } from "@actspace/shared/host-protocol";
type RemoteHandView = HostResult<"hosts.handList">[number];
import type { HandToolsResult, HostConnection, HostDescribeResult, HostEvent } from "@actspace/shared/host-protocol";

import { checkProxyToolName, type RemoteHandPorts, type RemoteHandServer } from "@actspace/tool-remote-hand";
import type { RemoteHostRegistry } from "./registry.js";

type HostState = {
  describe?: HostDescribeResult;
  tools?: HandToolsResult;
  toolsState: RemoteHandView["toolsState"];
  /** Bumped on every load and on every reconnect; a result for an older load is dropped. */
  load: number;
  /** How many `host.describe` results have been stored; a model change waits for it to grow after the restart. */
  described: number;
  wasConnected: boolean;
};

/**
 * What the desktop knows about each connected server beyond the connection itself: `host.describe` (hand or Agent, models),
 * the `hand.tools` list, and the user's switch. It feeds two readers: the Host port the proxy tools (`tool-remote-hand`) use
 * to register one tool per remote tool, and the settings list (`RemoteHandView`).
 *
 * The runtime boots before the registry exists, so `ports()` can be handed out first and starts empty; `attach()` fills it.
 */
export class RemoteHandDirectory {
  readonly #hosts = new Map<string, HostState>();
  readonly #listeners = new Set<() => void>();
  /** Spaces in which a server is a hand-mode member; the Space side fills it (`ServerAgents`). */
  #handSpaces: (hostId: string) => readonly string[] = () => [];
  #registry: RemoteHostRegistry | undefined;
  #detach: (() => void) | undefined;

  attach(registry: RemoteHostRegistry): void {
    this.#detach?.();
    this.#registry = registry;
    const stopChanges = registry.subscribe(() => this.#onConnections());
    const stopEvents = registry.subscribeEvents((hostId, event) => this.#onEvent(hostId, event));
    this.#detach = () => { stopChanges(); stopEvents(); };
    this.#onConnections();
  }

  dispose(): void { this.#detach?.(); this.#detach = undefined; this.#registry = undefined; this.#listeners.clear(); }

  /** The last `host.describe` of a server, kept across disconnects; undefined before the first read. */
  describe(hostId: string): HostDescribeResult | undefined { return this.#hosts.get(hostId)?.describe; }

  /** Tells the directory which Spaces use a server as a hand, and announces a change in them. */
  setHandSpaces(provider: (hostId: string) => readonly string[]): void { this.#handSpaces = provider; }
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
    if (state === undefined || state.tools?.digest === value.digest) return;
    this.refresh(hostId);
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
    if (registry === undefined) return;
    try {
      const tools = await registry.call(hostId, "hand.tools", {}) as HandToolsResult;
      if (state.load !== expected || this.#hosts.get(hostId) !== state) return;
      state.tools = tools; state.toolsState = "ready";
    } catch {
      if (state.load !== expected) return;
      delete state.tools;
      state.toolsState = "error";
    }
    this.#notify();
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
      const prefix = pref?.prefix ?? "";
      const describe = state?.describe;
      return {
        connectionId: connection.id, hostId: connection.hostId, name: connection.name,
        role: describe?.role ?? null,
        hand: describe?.capabilities.hand === true,
        enabled: describe?.capabilities.hand === true && this.#enabled(connection.hostId, pref?.handEnabled),
        prefix,
        toolsState: state?.toolsState ?? "none",
        tools: (state?.tools?.tools ?? []).map(tool => { const checked = checkProxyToolName(prefix, tool.name); return { name: tool.name, proxyName: checked.name, status: checked.ok ? "ok" : checked.reason }; }),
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
      if (state?.describe?.capabilities.hand !== true || state.tools === undefined || !pref?.prefix) continue;
      servers.push(serverOf(connection, pref.prefix, this.#enabled(connection.hostId, pref.handEnabled), state.describe, state.tools, this.#handSpaces(connection.hostId)));
    }
    return servers;
  }

  /** The port `tool-remote-hand` reads. `call` goes through the registry (the existing `HostClient.call`). */
  ports(): RemoteHandPorts {
    return {
      list: () => this.servers(),
      subscribe: listener => this.subscribe(listener),
      call: (serverId, method, params) => {
        const registry = this.#registry;
        return registry === undefined ? Promise.reject(new Error("Host is offline")) : registry.call(serverId, method, params);
      },
    };
  }
}

function serverOf(connection: HostConnection, prefix: string, enabled: boolean, describe: HostDescribeResult, tools: HandToolsResult, handSpaces: readonly string[]): RemoteHandServer {
  return {
    serverId: connection.hostId, serverName: connection.name, prefix, online: connection.state === "connected", enabled, handSpaces,
    platform: describe.platform, workspaceRoot: tools.workspaceRoot, sandbox: tools.sandbox, digest: tools.digest, tools: tools.tools,
  };
}
