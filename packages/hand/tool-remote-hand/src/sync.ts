import type { HandToolDescriptor } from "@actspace/shared/host-protocol";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { ToolRuntimeContract } from "@actspace/tool-runtime";
import { proxyDefinition, proxySignature } from "./descriptor.js";
import { executeRemoteCall } from "./execute.js";
import { checkProxyToolName, splitProxyToolName } from "./naming.js";
import type { RemoteHandPorts, RemoteHandServer } from "./types.js";

/** A server that stays offline this long loses its proxy tools (设计 7.5). */
export const REMOTE_HAND_OFFLINE_REMOVE_MS = 60_000;

type Registered = { readonly signature: string; readonly handle: ReturnType<ToolRuntimeContract["register"]> };
type ServerState = { readonly registered: Map<string, Registered>; offlineTimer?: ReturnType<typeof setTimeout> };

export type RemoteHandSyncOptions = {
  readonly runtime: ToolRuntimeContract;
  readonly ports: RemoteHandPorts;
  readonly offlineRemoveMs?: number;
  /** Test hook: how long a call waits for a dropped connection to come back. */
  readonly disconnectGraceMs?: number;
};

/** Who is asking for the proxy tools: see `RemoteHandSync.visibleTo`. */
export type RemoteHandViewer =
  | { readonly kind: "ordinary" }
  | { readonly kind: "coordinator"; readonly spaceId: string }
  | { readonly kind: "none" };

/** What the sync holds per server, for the service view and tests. */
export type ProxyToolView = { readonly serverId: string; readonly name: string; readonly tool: string };

/**
 * Keeps the Tool Runtime in step with the servers the desktop is connected to: one proxy tool per remote tool,
 * added when the server is online and handed to this machine, replaced when its definition changed, removed when
 * the server is switched off, removed from the list, or offline for 60 seconds.
 */
export class RemoteHandSync {
  readonly #options: RemoteHandSyncOptions;
  readonly #servers = new Map<string, ServerState>();
  #unsubscribe: (() => void) | undefined;
  #disposed = false;

  constructor(options: RemoteHandSyncOptions) { this.#options = options; }

  start(): void {
    if (this.#unsubscribe !== undefined || this.#disposed) return;
    this.#unsubscribe = this.#options.ports.subscribe(() => this.reconcile());
    this.reconcile();
  }

  /** Re-reads the server list and applies the difference. Safe to call at any time. */
  reconcile(): void {
    if (this.#disposed) return;
    const servers = this.#options.ports.list();
    const present = new Set(servers.map(server => server.serverId));
    for (const serverId of [...this.#servers.keys()]) if (!present.has(serverId)) this.#removeServer(serverId);
    for (const server of servers) this.#reconcileServer(server);
  }

  proxyTools(): readonly ProxyToolView[] {
    return [...this.#servers.entries()].flatMap(([serverId, state]) => [...state.registered.keys()].map(name => ({ serverId, name, tool: splitProxyToolName(name)?.tool ?? name })));
  }

  /**
   * Whether a proxy tool is offered to a session (server Agent design 12). An ordinary session sees the servers whose
   * switch is on; a Space coordinator sees the servers that are hand-mode members of its Space, switch or not; Space
   * Workers and server-member copies see none.
   */
  visibleTo(viewer: RemoteHandViewer, toolName: string): boolean {
    if (viewer.kind === "none") return false;
    const prefix = splitProxyToolName(toolName)?.prefix;
    const server = prefix === undefined ? undefined : this.#options.ports.list().find(item => item.prefix === prefix);
    if (server === undefined) return false;
    return viewer.kind === "ordinary" ? server.enabled : server.handSpaces?.includes(viewer.spaceId) === true;
  }

  /** Fires when the server list, a switch or a Space membership changed: visibility may have changed too. */
  subscribe(listener: () => void): () => void { return this.#options.ports.subscribe(listener); }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#unsubscribe?.();
    const handles = [...this.#servers.values()].flatMap(state => { clearTimeout(state.offlineTimer); return [...state.registered.values()].map(item => item.handle); });
    this.#servers.clear();
    await Promise.allSettled(handles.map(handle => handle.dispose()));
  }

  #state(serverId: string): ServerState {
    let state = this.#servers.get(serverId);
    if (state === undefined) { state = { registered: new Map() }; this.#servers.set(serverId, state); }
    return state;
  }

  #reconcileServer(server: RemoteHandServer): void {
    const state = this.#state(server.serverId);
    if (!server.enabled && (server.handSpaces?.length ?? 0) === 0) { this.#clearTools(state); return; }
    if (!server.online) {
      // Keep the tools for the grace period: a call made meanwhile fails at once ("server offline") and the tools are back with the connection.
      if (state.registered.size > 0 && state.offlineTimer === undefined) {
        state.offlineTimer = setTimeout(() => { state.offlineTimer = undefined; this.#clearTools(state); }, this.#options.offlineRemoveMs ?? REMOTE_HAND_OFFLINE_REMOVE_MS);
        state.offlineTimer.unref?.();
      }
      return;
    }
    clearTimeout(state.offlineTimer); state.offlineTimer = undefined;
    const wanted = new Map<string, HandToolDescriptor>();
    for (const tool of server.tools) {
      const checked = checkProxyToolName(server.prefix, tool.name);
      if (checked.ok) wanted.set(checked.name, tool);
    }
    for (const [name, item] of [...state.registered]) {
      const tool = wanted.get(name);
      if (tool === undefined || item.signature !== proxySignature(server, tool)) { state.registered.delete(name); void item.handle.dispose().catch(() => undefined); }
    }
    for (const [name, tool] of wanted) {
      if (state.registered.has(name)) continue;
      try { state.registered.set(name, { signature: proxySignature(server, tool), handle: this.#register(server, tool, name) }); }
      catch { /* a name another plugin already owns is skipped; the rest still register */ }
    }
  }

  #register(server: RemoteHandServer, tool: HandToolDescriptor, name: string) {
    const { ports } = this.#options;
    const serverId = server.serverId;
    const deps = {
      ports, serverId, tool, proxyName: name,
      server: () => ports.list().find(item => item.serverId === serverId),
      waitOnline: (id: string, ms: number, signal?: AbortSignal) => waitOnline(ports, id, ms, signal),
      ...(this.#options.disconnectGraceMs === undefined ? {} : { graceMs: this.#options.disconnectGraceMs }),
    };
    return this.#options.runtime.register({
      definition: proxyDefinition(server, tool, name),
      executor: { concurrencySafe: tool.concurrency !== "exclusive", execute: (args: Readonly<Record<string, RuntimeJsonValue>>, context) => executeRemoteCall(args, context, deps) },
    });
  }

  #clearTools(state: ServerState): void {
    clearTimeout(state.offlineTimer); state.offlineTimer = undefined;
    for (const item of state.registered.values()) void item.handle.dispose().catch(() => undefined);
    state.registered.clear();
  }

  #removeServer(serverId: string): void {
    const state = this.#servers.get(serverId);
    if (state === undefined) return;
    this.#clearTools(state);
    this.#servers.delete(serverId);
  }
}

/** Resolves true when the server is online (now or before `ms` passes), false on timeout or abort. */
export function waitOnline(ports: RemoteHandPorts, serverId: string, ms: number, signal?: AbortSignal): Promise<boolean> {
  const online = () => ports.list().some(server => server.serverId === serverId && server.online);
  if (online()) return Promise.resolve(true);
  return new Promise<boolean>(resolve => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: boolean) => { clearTimeout(timer); unsubscribe(); signal?.removeEventListener("abort", onAbort); resolve(value); };
    const onAbort = () => finish(false);
    const unsubscribe = ports.subscribe(() => { if (online()) finish(true); });
    timer = setTimeout(() => finish(false), ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
