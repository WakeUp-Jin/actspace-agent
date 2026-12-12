import { randomUUID } from "node:crypto";
import { pairedRelease } from "./forward.js";
import { isReplacementHostText } from "@actspace/shared";
import { WebSocket } from "ws";
import { HostClient, type HostSocket } from "@actspace/client/host";
import { HostError, isRecord, HOST_PROTOCOL, SSH_ALIAS_PATTERN, connectionCodeEndpoint, formatConnectionCode, parseConnectionCode } from "@actspace/shared/host-protocol";
import { makeServerPrefix } from "@actspace/tool-remote-hand";
import type { AddHostInput, HostConnection, HostEndpoint, HostEvent, HostMethod, HostPairingProgress } from "@actspace/shared/host-protocol";
import type { PeerLinks } from "./peers.js";
import { HostPairing } from "./pairing.js";
/** Adapt ws error events, which have neither a data nor a code field. */
function hostSocket(socket: WebSocket): HostSocket {
  const errors = new Map<Parameters<HostSocket["addEventListener"]>[1], () => void>();
  return {
    get readyState() { return socket.readyState; },
    send: data => socket.send(data),
    close: (code, reason) => socket.close(code, reason),
    addEventListener(type, listener) {
      if (type === "message" || type === "close") socket.addEventListener(type, listener);
      else if (type === "error") {
        const notify = () => listener({});
        errors.set(listener, notify);
        socket.addEventListener("error", notify);
      } else throw new Error("Unsupported Host socket event");
    },
    removeEventListener(type, listener) {
      if (type === "message" || type === "close") socket.removeEventListener(type, listener);
      else if (type === "error") {
        const notify = errors.get(listener);
        if (notify) socket.removeEventListener("error", notify);
        errors.delete(listener);
      }
    }
  };
}
export interface Credentials {
  readConfig(key: string): Promise<unknown>;
  writeConfig(key: string, value: unknown): Promise<void>;
  afterCommit(commit: () => void): void;
  get(id:string):Promise<string|undefined>;
  set(id:string,value:string):Promise<void>;
  delete(id:string):Promise<void>;
}
import { openSshTunnel, type SshTunnel } from "./ssh.js";
/** `prefix` is the proxy tool name prefix, fixed at pairing; `handEnabled` is the user's switch (absent: the server role decides). */
type SaveConnection = (write: () => Promise<void>) => Promise<void>;
type Entry = { info: HostConnection; prefix: string; handEnabled?: boolean; client?: HostClient; tunnel?: SshTunnel; retry?: ReturnType<typeof setTimeout>; attempt: number; generation: number; connecting?: Promise<void> };
export class RemoteHostRegistry {
  readonly #entries = new Map<string, Entry>();
  // Removing and pairing the same host again must also invalidate deferred releases.
  #nextLink = 0;

  readonly #listeners = new Set<() => void>();
  readonly #events = new Set<(hostId: string, event: HostEvent, scope?: symbol) => void>();
  readonly #pairings = new Map<string, { task: HostPairing; done: Promise<HostConnection> }>();
  readonly #pairingListeners = new Set<(progress: HostPairingProgress) => void>();
  subscribePairing(listener: (progress: HostPairingProgress) => void) { this.#pairingListeners.add(listener); return () => { this.#pairingListeners.delete(listener); }; }
  async cancelPairing(requestId: string): Promise<void> {
    const pairing = this.#pairings.get(requestId);
    if (!pairing) return;
    pairing.task.cancel();
    await pairing.done.catch(() => undefined);
  }
  #closed = false;
  #adds: Promise<unknown> = Promise.resolve();
  constructor(private readonly credentials: Credentials, private readonly appVersion: string, private readonly peers: PeerLinks) {}
  generation(host:string) {
    const entry=[...this.#entries.values()].find(e=>e.info.hostId===host);
    return entry?.info.state==="connected" ? entry.generation : undefined;
  }
  supports(host:string,method:HostMethod) {
    return [...this.#entries.values()].find(e=>e.info.hostId===host)?.client?.hello?.capabilities[method]===1;
  }
  list(): HostConnection[] { return [...this.#entries.values()].map(entry => ({ ...entry.info, endpoint: { ...entry.info.endpoint } })); }
  subscribe(listener: () => void) { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }
  subscribeEvents(listener: (hostId: string, event: HostEvent) => void, scopes?: ReadonlySet<symbol>) {
    const receive = (host: string, event: HostEvent, scope?: symbol) => {
      if (!scopes || (scope && scopes.has(scope))) listener(host, event);
    };
    this.#events.add(receive);
    return () => { this.#events.delete(receive); };
  }
  #emit() { for (const listener of this.#listeners) { try { listener(); } catch { /* observer */ } } }
  async open(): Promise<void> {
    const saved = await this.credentials.readConfig("connections");
    if (saved === undefined) return;
    if (!Array.isArray(saved)) throw new Error("Invalid Host registry");
    for (const item of saved) {
      if (!item || typeof item.id !== "string" || typeof item.hostId !== "string" || typeof item.name !== "string") throw new Error("Invalid Host registry entry");
      validateEndpoint(item.endpoint);
      const prefix = typeof item.prefix === "string" && item.prefix ? item.prefix : makeServerPrefix(item.name, [...this.#entries.values()].map(entry => entry.prefix));
      const state = await this.credentials.get(item.hostId) ? "offline" : "revoked";
      if (state !== "revoked") this.peers.remember({ hostId: item.hostId, pairingId: item.id, direction: "acceptor" });
      this.#entries.set(item.id, { info: { id: item.id, hostId: item.hostId, name: item.name, endpoint: item.endpoint, state }, prefix, ...(typeof item.handEnabled === "boolean" ? { handEnabled: item.handEnabled } : {}), attempt: 0, generation: 0 });
    }
    for (const [id, entry] of this.#entries) if (entry.info.state === "offline") void this.reconnect(id).catch(() => undefined);
  }
  /**
   * Adds a server from a pasted connection code. A direct code names the server by its own host name and can use `address`
   * in place of the code's host (a private address replaced by the public one); an SSH code opens a tunnel to its alias,
   * which is also the name, and ignores `address`. `sshAlias` overrides either code with that SSH alias and name.
   */
  addByCode(text: string, requestId: string, address: string | undefined, sshAlias: string | undefined, save: SaveConnection): Promise<HostConnection> {
    const parsed = typeof text === "string" ? parseConnectionCode(text) : null;
    if (parsed === null || (sshAlias && !SSH_ALIAS_PATTERN.test(sshAlias))) return Promise.reject(new Error("Invalid connection code"));
    if (sshAlias || parsed.kind === "ssh") {
      const alias = sshAlias || (parsed.kind === "ssh" ? parsed.alias : "");
      return this.#queueAdd({ requestId, name: alias, endpoint: { kind: "ssh", alias, port: parsed.port }, code: parsed.code }, false,save);
    }
    const host = address === undefined || address.trim() === "" ? parsed.host : address.trim();
    if (host !== parsed.host && !isReplacementHostText(host)) return Promise.reject(new Error("Invalid connection code"));
    const replaced = host === parsed.host ? parsed : parseConnectionCode(formatConnectionCode({ ...parsed, host }));
    if (replaced === null || replaced.kind !== "direct") return Promise.reject(new Error("Invalid connection code"));
    return this.#queueAdd({ requestId, name: replaced.host, endpoint: { kind: "wss", url: connectionCodeEndpoint(replaced) }, code: replaced.code }, true,save);
  }
  #queueAdd(input: AddHostInput, nameFromHost: boolean, save: SaveConnection): Promise<HostConnection> {
    const requestId = input.requestId ?? randomUUID();
    if (this.#closed || this.#pairings.has(requestId)) return Promise.reject(new Error("Pairing unavailable"));
    const task = new HostPairing(requestId, progress => {
      for (const listener of this.#pairingListeners) { try { listener(progress); } catch { /* observer */ } }
    });
    const previous = this.#adds;
    const next = task.wait(previous).then(() => { task.check(); return this.#add(input, nameFromHost, task,save); });
    // A cancelled queued request must finish without waiting for another user's authorization.
    const done = next.then(result => { task.finish(); return result; }, error => { throw task.finish(error); })
      .finally(() => this.#pairings.delete(requestId));
    // Running #add owns cleanup. Do not release the serialized add queue until it has unwound.
    this.#adds = Promise.all([previous.catch(() => undefined), next.catch(() => undefined)]).then(() => undefined);
    this.#pairings.set(requestId, { task, done });
    return done;
  }
  async #add(input: AddHostInput, nameFromHost: boolean, task: HostPairing, save: SaveConnection): Promise<HostConnection> {
    if (!input.name?.trim() || input.name.length > 128 || !input.code || input.code.length > 128) throw new Error("Invalid Host name or pairing code");
    validateEndpoint(input.endpoint);
    const entry: Entry = { info: { id: "", hostId: "", name: input.name.trim(), endpoint: { ...input.endpoint }, state: "connecting" }, prefix: "", attempt: 0, generation: 0 };
    const cancel = () => { entry.generation++; entry.client?.close(); };
    task.signal.addEventListener("abort", cancel, { once: true });
    try {
      const pairToken = await this.#connect(entry, input.code, task);
      task.check();
      if (nameFromHost) {
        try {
          const described = await task.wait(entry.client!.call("host.describe", {})) as { hostName?: unknown };
          if (typeof described?.hostName === "string" && described.hostName.trim()) entry.info.name = described.hostName.trim().slice(0, 128);
        } catch { task.check(); /* the address stays as the name */ }
      }
      task.check();
      entry.prefix = makeServerPrefix(entry.info.name, [...this.#entries.values()].map(value => value.prefix));
      if ([...this.#entries.values()].some(value => value.info.hostId === entry.info.hostId)) throw new Error("Host is already connected");
      if(!pairToken)throw new Error("No device credential");
      await save(async () => {
        task.check();
        await this.credentials.set(entry.info.hostId, pairToken);
        await this.#save([...this.#entries.values(), entry]);
        task.check();
        task.commit();
        this.credentials.afterCommit(() => {
          this.#entries.set(entry.info.id, entry);
          this.#activate(entry);
          this.#emit();
        });
      });
      return { ...entry.info, endpoint: { ...entry.info.endpoint } };
    } catch (error) {
      entry.generation++; entry.client?.close(); await entry.tunnel?.close();
      throw task.signal.aborted ? task.signal.reason : error;
    } finally { task.signal.removeEventListener("abort", cancel); }
  }
  async remove(id: string): Promise<void> {
    const entry = this.#entry(id);
    await this.credentials.delete(entry.info.hostId);
    await this.#save([...this.#entries.values()].filter(other => other !== entry));
    this.credentials.afterCommit(() => {
      clearTimeout(entry.retry);
      entry.generation++;
      this.#entries.delete(id);
      this.peers.remove(id);
      if (entry.client?.supports("devices.revoke")) void entry.client.call("devices.revoke", { deviceId: id }).catch(() => {});
      entry.client?.close();
      void entry.tunnel?.close().catch(() => {});
      this.#emit();
    });
  }
  reconnect(id: string): Promise<void> {
    const entry = this.#entry(id);
    if (entry.info.state === "revoked") return Promise.reject(new HostError("REVOKED", "Pair again"));
    return entry.connecting ??= this.#connect(entry).then(() => undefined).finally(() => { entry.connecting = undefined; });
  }
  /** What the 「手」 directory needs besides the connection itself. */
  handPrefs(): readonly { readonly id: string; readonly hostId: string; readonly prefix: string; readonly handEnabled: boolean | undefined }[] {
    return [...this.#entries.values()].map(entry => ({ id: entry.info.id, hostId: entry.info.hostId, prefix: entry.prefix, handEnabled: entry.handEnabled }));
  }
  async setHandEnabled(id: string, enabled: boolean): Promise<void> {
    const entry = this.#entry(id);
    await this.#save([...this.#entries.values()].map(other => other === entry ? { ...entry, handEnabled: enabled } : other));
    this.credentials.afterCommit(() => {
      entry.handEnabled = enabled;
      this.#emit();
    });
  }
  async call(hostId: string, method: HostMethod, params: Readonly<Record<string, unknown>>, scope?: symbol, forwarded = false): Promise<unknown> {
    const entry = [...this.#entries.values()].find(entry => entry.info.hostId === hostId);
    if (!entry?.client || entry.info.state !== "connected") return Promise.reject(new Error("Host is offline"));
    if (entry.client.hello?.capabilities[method]!==1) throw new HostError("MISSING_CAPABILITY",`没有这个能力: ${method}`);
    const stop = pairedRelease(method);
    if (stop && !this.supports(hostId, stop)) throw new HostError("MISSING_CAPABILITY", "缺少撤订能力 " + stop);
    return entry.client.call(method, params, scope, forwarded ? { forwarded: true } : undefined);
  }
  #activate(entry: Entry) {
    const client = entry.client, peers = this.peers;
    if (!client) return;
    const { id, hostId } = entry.info;
    const generation = entry.generation;
    const peer = { hostId, pairingId: id, direction: "acceptor" as const };
    peers.remember(peer);
    if (!client.supports("peer.ready") || !client.supports("peer.request")) return;
    const activated = client.call("peer.ready").then(() => {
      if (generation !== entry.generation || entry.info.state !== "connected" || this.#closed) return;
      peers.connect(peer, String(generation), request => client.call("peer.request", request));
    }).catch(() => { if (generation === entry.generation) client.close(); });
    client.setPeerHandler(async request => {
      await activated;
      return peers.receive(id, String(generation), request);
    });
  }
  async #connect(entry: Entry, code?: string, pairing?: HostPairing): Promise<string | undefined> {
    const generation = ++this.#nextLink;
    this.peers.disconnect(entry.info.id, String(entry.generation));
    entry.generation = generation;
    clearTimeout(entry.retry); entry.client?.close(); await entry.tunnel?.close();
    entry.info.state = "connecting"; delete entry.info.error; this.#emit();
    const wait = <T>(work: Promise<T>): Promise<T> => pairing ? pairing.wait(work) : work;
    let pairToken: string | undefined;
    let socket: WebSocket | undefined, ownedClient: HostClient | undefined, ownedTunnel: SshTunnel | undefined;
    try {
      const endpoint = entry.info.endpoint;
      ownedTunnel = endpoint.kind === "ssh" ? await openSshTunnel(endpoint.alias, endpoint.port, undefined, pairing?.signal) : undefined;
      if (this.#closed || generation !== entry.generation) throw new Error("Connection superseded");
      entry.tunnel = ownedTunnel;
      const url = endpoint.kind === "wss" ? endpoint.url : `ws://127.0.0.1:${entry.tunnel!.port}/rpc`;
      socket = new WebSocket(url, { handshakeTimeout: 10000, maxPayload: 1024 * 1024 });
      await wait(new Promise<void>((resolve, reject) => { socket!.once("open", resolve); socket!.once("error", reject); }));
      const serviceHostId = this.peers.localHostId();
      const capabilities = { "peer.request": 1 };
      const client = new HostClient(hostSocket(socket), 30_000, this.appVersion, capabilities); ownedClient = client; entry.client = client;
      if (code) {
        // Hello is read-only. Reject known identity before auth.pair consumes a code.
        const hello = await wait(client.call("host.hello", { protocol: HOST_PROTOCOL, programVersion: this.appVersion, capabilities, serviceHostId }));
        if (!isRecord(hello) || typeof hello.hostId !== "string") throw new HostError("INCOMPATIBLE_PROTOCOL", "Invalid Host identity");
        if (!isRecord(hello.capabilities) || hello.capabilities["host.observe"] !== 1 || hello.capabilities["host.unobserve"] !== 1)
          throw new HostError("MISSING_CAPABILITY", "缺少配对的 host.observe 和 host.unobserve 能力");
        if ([...this.#entries.values()].some(value => value !== entry && value.info.hostId === hello?.hostId)) throw new Error("Host is already connected");
      }
      const token = code ? undefined : await this.credentials.get(entry.info.hostId);
      if (!code && !token) throw new Error("Device credential unavailable; pair again");
      pairing?.advance("authenticate");
      const result = await wait(client.authenticate(code ? { code, name: "ActSpace Host", ...(entry.info.hostId ? { expectedHostId: entry.info.hostId } : {}) } : { token: token!, expectedHostId: entry.info.hostId }, serviceHostId));
      if (code) entry.info.id = result.deviceId;
      else if (entry.info.id !== result.deviceId) throw new HostError("REVOKED", "Pairing changed");
      if (pairing) pairing.codeUsed = true;
      if (this.#closed || generation !== entry.generation) throw new Error("Connection superseded");
      if (code && [...this.#entries.values()].some(value => value !== entry && value.info.hostId === result.hostId)) throw new Error("Host is already connected");
      if (result.token) {
        pairing?.advance("credentials");
        if (pairing) pairToken = result.token;
        else await this.credentials.set(result.hostId, result.token);
      }
      pairing?.check();
      pairing?.advance("verify");
      entry.info.hostId = result.hostId; entry.info.state = "connected"; entry.attempt = 0;
      client.subscribe((event, scope) => { if (generation!==entry.generation || this.#closed)return; for (const listener of this.#events) { try { listener(entry.info.hostId, event, scope); } catch { /* observer */ } } });
      socket.once("close", code => {
        if (generation !== entry.generation || this.#closed || !this.#entries.has(entry.info.id)) return;
        if (code === 4003) this.#revoke(entry);
        else this.peers.disconnect(entry.info.id, String(generation));
        entry.info.state = code === 4003 ? "revoked" : "offline"; this.#emit();
        if (code !== 4003) this.#retry(entry);
      });
      if (!client.supports("host.unobserve")) throw new HostError("MISSING_CAPABILITY", "缺少撤订能力 host.unobserve");
      await wait(client.call("host.observe", {}));
      pairing?.check();
      if (!pairing) { this.#activate(entry); this.#emit(); }
      return pairToken;
    } catch (error) {
      socket?.terminate(); ownedClient?.close(); await ownedTunnel?.close();
      if (pairing?.signal.aborted) throw pairing.signal.reason;
      if (generation !== entry.generation) return;
      entry.client = undefined; entry.tunnel = undefined;
      const kind = error && typeof error === "object" && "kind" in error ? error.kind : undefined;
      entry.info.state = kind === "REVOKED" || kind === "UNAUTHENTICATED" ? "revoked" : kind === "INCOMPATIBLE_PROTOCOL" || kind === "FORBIDDEN" ? "incompatible" : "offline";
      if (!code && entry.info.state === "revoked") this.#revoke(entry);
      entry.info.error = error instanceof Error ? error.message : "Host connection failed"; this.#emit();
      if (!code && entry.info.state === "offline") this.#retry(entry);
      throw error;
    }
  }
  #revoke(entry: Entry) {
    this.peers.remove(entry.info.id);
    void this.credentials.delete(entry.info.hostId).catch(() => {
      entry.info.error = "Could not remove the revoked credential";
      this.#emit();
    });
  }
  #retry(entry: Entry) {
    if (this.#closed || !this.#entries.has(entry.info.id)) return;
    clearTimeout(entry.retry);
    entry.retry = setTimeout(() => { void this.reconnect(entry.info.id).catch(() => undefined); }, Math.round(Math.min(30000, 1000 * 2 ** Math.min(entry.attempt++, 5)) * (0.9 + Math.random() * 0.2)));
    entry.retry.unref();
  }
  #entry(id: string) { const entry = this.#entries.get(id); if (!entry) throw new Error("Host connection not found"); return entry; }
  #save(entries: Entry[]): Promise<void> {
    return this.credentials.writeConfig("connections", entries.map(({ info, prefix, handEnabled }) => ({
      id: info.id, hostId: info.hostId, name: info.name, endpoint: info.endpoint, prefix,
      ...(handEnabled === undefined ? {} : { handEnabled }),
    })));
  }
  async dispose(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#pairings.keys()].map(id => this.cancelPairing(id)));
    await Promise.all([...this.#entries.values()].map(async entry => { clearTimeout(entry.retry); entry.generation++; entry.client?.close(); await entry.tunnel?.close(); }));
  }
}
export function validateEndpoint(endpoint: HostEndpoint): void {
  if (!endpoint || typeof endpoint !== "object") throw new Error("Invalid Host endpoint");
  if (endpoint.kind === "wss") {
    const url = new URL(endpoint.url);
    // `ws://` is what a connection code gives (V1 sends plain text); `wss://` stays for a Host behind TLS.
    if ((url.protocol !== "wss:" && url.protocol !== "ws:") || url.username || url.password || url.hash || url.search || url.pathname !== "/rpc") throw new Error("Use a ws:// or wss:// URL ending in /rpc without credentials or query parameters");
  } else if (endpoint.kind === "ssh") {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(endpoint.alias) || !Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535) throw new Error("Invalid SSH alias or Host port");
  } else throw new Error("Unsupported Host transport");
}
