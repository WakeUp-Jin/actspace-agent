import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { isReplacementHostText } from "@actspace/shared";
import { WebSocket } from "ws";
import { HostClient, type HostSocket } from "@actspace/client/host";
import { HostError, isRecord, HOST_PROTOCOL, SSH_ALIAS_PATTERN, connectionCodeEndpoint, formatConnectionCode, parseConnectionCode } from "@actspace/shared/host-protocol";
import { makeServerPrefix } from "@actspace/tool-remote-hand";
import type { AddHostInput, HostConnection, HostEndpoint, HostEvent, HostMethod, HostPairingProgress } from "@actspace/shared/host-protocol";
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
  get(id:string):Promise<string|undefined>;
  set(id:string,value:string):Promise<void>;
  delete(id:string):Promise<void>;
}
import { openSshTunnel, type SshTunnel } from "./ssh.js";
/** `prefix` is the proxy tool name prefix, fixed at pairing; `handEnabled` is the user's switch (absent: the server role decides). */
type SaveToken=(id:string,token:string)=>Promise<void>;
type Entry = { info: HostConnection; prefix: string; handEnabled?: boolean; client?: HostClient; tunnel?: SshTunnel; retry?: ReturnType<typeof setTimeout>; attempt: number; generation: number; connecting?: Promise<void> };
export class RemoteHostRegistry {
  readonly #entries = new Map<string, Entry>();

  readonly #listeners = new Set<() => void>();
  readonly #events = new Set<(hostId: string, event: HostEvent) => void>();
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
  #writes: Promise<unknown> = Promise.resolve();
  #adds: Promise<unknown> = Promise.resolve();
  constructor(private readonly root: string,private readonly credentials:Credentials) {}
  generation(host:string) {
    const entry=[...this.#entries.values()].find(e=>e.info.hostId===host);
    return entry?.info.state==="connected" ? entry.generation : undefined;
  }
  supports(host:string,method:HostMethod) {
    return [...this.#entries.values()].find(e=>e.info.hostId===host)?.client?.hello?.capabilities[method]===1;
  }
  list(): HostConnection[] { return [...this.#entries.values()].map(entry => ({ ...entry.info, endpoint: { ...entry.info.endpoint } })); }
  subscribe(listener: () => void) { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }
  subscribeEvents(listener: (hostId: string, event: HostEvent) => void) { this.#events.add(listener); return () => { this.#events.delete(listener); }; }
  #emit() { for (const listener of this.#listeners) { try { listener(); } catch { /* observer */ } } }
  async open(): Promise<void> {
    let saved: unknown;
    try { saved = JSON.parse(await readFile(join(this.root, "connections.json"), "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    if (!Array.isArray(saved)) throw new Error("Invalid Host registry");
    for (const item of saved) {
      if (!item || typeof item.id !== "string" || typeof item.hostId !== "string" || typeof item.name !== "string") throw new Error("Invalid Host registry entry");
      validateEndpoint(item.endpoint);
      const prefix = typeof item.prefix === "string" && item.prefix ? item.prefix : makeServerPrefix(item.name, [...this.#entries.values()].map(entry => entry.prefix));
      this.#entries.set(item.id, { info: { id: item.id, hostId: item.hostId, name: item.name, endpoint: item.endpoint, state: "offline" }, prefix, ...(typeof item.handEnabled === "boolean" ? { handEnabled: item.handEnabled } : {}), attempt: 0, generation: 0 });
    }
    for (const id of this.#entries.keys()) void this.reconnect(id).catch(() => undefined);
  }
  add(input: AddHostInput): Promise<HostConnection> {
    return this.#queueAdd({ ...input, endpoint: { ...input.endpoint } }, false);
  }
  /**
   * Adds a server from a pasted connection code. A direct code names the server by its own host name and can use `address`
   * in place of the code's host (a private address replaced by the public one); an SSH code opens a tunnel to its alias,
   * which is also the name, and ignores `address`. `sshAlias` overrides either code with that SSH alias and name.
   */
  addByCode(text: string, requestId?: string, address?: string, sshAlias?: string, save?:SaveToken): Promise<HostConnection> {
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
  #queueAdd(input: AddHostInput, nameFromHost: boolean, save?:SaveToken): Promise<HostConnection> {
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
  async #add(input: AddHostInput, nameFromHost: boolean, task: HostPairing, save?:SaveToken): Promise<HostConnection> {
    if (!input.name?.trim() || input.name.length > 128 || !input.code || input.code.length > 128) throw new Error("Invalid Host name or pairing code");
    validateEndpoint(input.endpoint);
    const entry: Entry = { info: { id: randomUUID(), hostId: "", name: input.name.trim(), endpoint: { ...input.endpoint }, state: "connecting" }, prefix: "", attempt: 0, generation: 0 };
    let credentialsWritten = false, savingConnection = false;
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
      await (save ?? this.credentials.set.bind(this.credentials))(entry.info.hostId,pairToken);
      credentialsWritten = true;
      task.check();
      savingConnection = true;
      await this.#save(entry, task.signal);
      task.check();
      this.#entries.set(entry.info.id, entry);
      this.#emit(); return { ...entry.info, endpoint: { ...entry.info.endpoint } };
    } catch (error) {
      entry.generation++; entry.client?.close(); await entry.tunnel?.close();
      // Roll back committed bytes before acknowledging cancellation; queued writers have nothing to undo.
      if (credentialsWritten) await this.credentials.delete(entry.info.hostId);
      if (savingConnection) await this.#save();
      throw task.signal.aborted ? task.signal.reason : error;
    } finally { task.signal.removeEventListener("abort", cancel); }
  }
  async remove(id: string, forget=(id:string)=>this.credentials.delete(id)): Promise<void> {
    const entry = this.#entry(id); await forget(entry.info.hostId); clearTimeout(entry.retry); entry.generation++;
    this.#entries.delete(id); entry.client?.close(); await entry.tunnel?.close();
    await this.#save(); this.#emit();
  }
  reconnect(id: string): Promise<void> {
    const entry = this.#entry(id);
    return entry.connecting ??= this.#connect(entry).then(() => undefined).finally(() => { entry.connecting = undefined; });
  }
  /** What the 「手」 directory needs besides the connection itself. */
  handPrefs(): readonly { readonly id: string; readonly hostId: string; readonly prefix: string; readonly handEnabled: boolean | undefined }[] {
    return [...this.#entries.values()].map(entry => ({ id: entry.info.id, hostId: entry.info.hostId, prefix: entry.prefix, handEnabled: entry.handEnabled }));
  }
  async setHandEnabled(id: string, enabled: boolean): Promise<void> {
    const entry = this.#entry(id);
    entry.handEnabled = enabled;
    await this.#save(); this.#emit();
  }
  call(hostId: string, method: HostMethod, params: Readonly<Record<string, unknown>>): Promise<unknown> {
    const entry = [...this.#entries.values()].find(entry => entry.info.hostId === hostId);
    if (!entry?.client || entry.info.state !== "connected") return Promise.reject(new Error("Host is offline"));
    if (entry.client.hello?.capabilities[method]!==1) throw new HostError("MISSING_CAPABILITY",`没有这个能力: ${method}`);
    return entry.client.call(method, params);
  }
  async #connect(entry: Entry, code?: string, pairing?: HostPairing): Promise<string | undefined> {
    const generation = ++entry.generation; clearTimeout(entry.retry); entry.client?.close(); await entry.tunnel?.close();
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
      const client = new HostClient(hostSocket(socket)); ownedClient = client; entry.client = client;
      if (code) {
        // Hello is read-only. Reject known identity before auth.pair consumes a code.
        const hello = await wait(client.call("host.hello", { protocol: HOST_PROTOCOL, programVersion:"0.1.0", capabilities:{} }));
        if (!isRecord(hello) || typeof hello.hostId !== "string") throw new HostError("INCOMPATIBLE_PROTOCOL", "Invalid Host identity");
        if ([...this.#entries.values()].some(value => value !== entry && value.info.hostId === hello?.hostId)) throw new Error("Host is already connected");
      }
      const token = code ? undefined : await this.credentials.get(entry.info.hostId);
      if (!code && !token) throw new Error("Device credential unavailable; pair again");
      pairing?.advance("authenticate");
      const result = await wait(client.authenticate(code ? { code, name: "ActSpace Host", ...(entry.info.hostId ? { expectedHostId: entry.info.hostId } : {}) } : { token: token!, expectedHostId: entry.info.hostId }));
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
      client.subscribe(event => { if (generation!==entry.generation || this.#closed)return; for (const listener of this.#events) { try { listener(entry.info.hostId, event); } catch { /* observer */ } } });
      socket.once("close", code => {
        if (generation !== entry.generation || this.#closed || !this.#entries.has(entry.info.id)) return;
        entry.info.state = code === 4003 ? "revoked" : "offline"; this.#emit();
        if (code !== 4003) this.#retry(entry);
      });
      await wait(client.call("host.observe", {}));
      pairing?.check();
      if (!pairing) this.#emit();
      return pairToken;
    } catch (error) {
      socket?.terminate(); ownedClient?.close(); await ownedTunnel?.close();
      if (pairing?.signal.aborted) throw pairing.signal.reason;
      if (generation !== entry.generation) return;
      entry.client = undefined; entry.tunnel = undefined;
      const kind = error && typeof error === "object" && "kind" in error ? error.kind : undefined;
      entry.info.state = kind === "REVOKED" || kind === "UNAUTHENTICATED" ? "revoked" : kind === "INCOMPATIBLE_PROTOCOL" || kind === "FORBIDDEN" ? "incompatible" : "offline";
      entry.info.error = error instanceof Error ? error.message : "Host connection failed"; this.#emit();
      if (!code && entry.info.state === "offline") this.#retry(entry);
      throw error;
    }
  }
  #retry(entry: Entry) {
    if (this.#closed || !this.#entries.has(entry.info.id)) return;
    clearTimeout(entry.retry);
    entry.retry = setTimeout(() => { void this.reconnect(entry.info.id).catch(() => undefined); }, Math.round(Math.min(30000, 1000 * 2 ** Math.min(entry.attempt++, 5)) * (0.9 + Math.random() * 0.2)));
    entry.retry.unref();
  }
  #entry(id: string) { const entry = this.#entries.get(id); if (!entry) throw new Error("Host connection not found"); return entry; }
  #save(extra?: Entry, signal?: AbortSignal): Promise<void> {
    const next = this.#writes.then(async () => {
      // Read the current entries when this writer runs, including adds committed by earlier writers.
      const snapshot = [...this.#entries.values(), ...(extra ? [extra] : [])].map(({ info, prefix, handEnabled }) => ({ id: info.id, hostId: info.hostId, name: info.name, endpoint: info.endpoint, prefix, ...(handEnabled === undefined ? {} : { handEnabled }) }));
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const target = join(this.root, "connections.json");
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        signal?.throwIfAborted();
        await writeFile(temporary, JSON.stringify(snapshot), { mode: 0o600, flag: "wx" });
        signal?.throwIfAborted();
        await rename(temporary, target);
      } finally { await rm(temporary, { force: true }); }
    });
    this.#writes = next.catch(() => undefined); return next;
  }
  async dispose(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#pairings.keys()].map(id => this.cancelPairing(id)));
    await Promise.all([...this.#entries.values()].map(async entry => { clearTimeout(entry.retry); entry.generation++; entry.client?.close(); await entry.tunnel?.close(); }));
    await this.#writes;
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
