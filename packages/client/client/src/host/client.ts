import { attachmentRejection, isPeerRequest, peerRequestTimeout, validSessionHistoryResult, type PeerRequest } from "@actspace/shared/host-protocol";
import { matches, notification, positioned } from "./notification.js";
import { HOST_PROTOCOL, HOST_LIMITS, isHostMethod, type HostCapabilities, type HostObservationPosition, HostError, isRecord, type HostHello, type HostMethod, type HostEvent, type HostErrorKind } from "@actspace/shared/host-protocol";
/** Minimal browser-compatible WebSocket port; Node transport is injected by the Host shell. */
export interface HostSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: { data?: unknown; code?: number }) => void): void;
  removeEventListener(type: string, listener: (event: { data?: unknown; code?: number }) => void): void;
}
function capabilities(value: unknown): value is HostCapabilities {
  return isRecord(value) && Object.entries(value).every(([name, version]) => isHostMethod(name) && Number.isSafeInteger(version) && Number(version) > 0);
}
const errorKinds = {
  UNAUTHENTICATED: true, REVOKED: true, INCOMPATIBLE_PROTOCOL: true, CONFLICT: true,
  MAINTENANCE: true, NOT_FOUND: true, LIMIT_EXCEEDED: true, RECOVERY_BLOCKED: true,
  MISSING_CAPABILITY: true, FORBIDDEN: true,
} satisfies Record<HostErrorKind, true>;
function errorKind(value: unknown): value is HostErrorKind {
  return typeof value === "string" && Object.hasOwn(errorKinds, value);
}
function validHello(value: unknown): value is HostHello {
  return isRecord(value) && value.protocol === HOST_PROTOCOL && typeof value.hostId === "string" && !!value.hostId &&
    typeof value.epoch === "string" && !!value.epoch && typeof value.programVersion === "string" && !!value.programVersion.trim() &&
    capabilities(value.capabilities) && typeof value.state === "string" && ["ready", "blocked", "draining"].includes(value.state) &&
    isRecord(value.limits) && Object.entries(HOST_LIMITS).every(([name, limit]) => isRecord(value.limits) && value.limits[name] === limit);
}
type Route = { targetHostId: string; forwarded?: never } | { forwarded: true; targetHostId?: never };
type Pending = { method: HostMethod; targetHostId?: string; scope?: symbol; params: Readonly<Record<string, unknown>>; resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };
export class HostDisconnectedError extends Error {
  constructor() { super("Host connection lost; mutation acknowledgement may be unknown"); this.name = "HostDisconnectedError"; }
}
/** No automatic mutation retry and no offline submission queue. */
export class HostClient {
  readonly #pending = new Map<number, Pending>();
  readonly #listeners = new Set<(event: HostEvent, scope?: symbol) => void>();
  readonly #positions = new Map<string, HostObservationPosition & { scope?: symbol }>();
  #nextId = 1;
  #reverse?: (request: PeerRequest) => Promise<unknown>;
  #activeReverse = 0;
  setPeerHandler(handler: (request: PeerRequest) => Promise<unknown>) {
    this.#reverse = handler;
  }
  async #answerPeer(id: string, params: unknown) {
    this.#activeReverse++;
    const reply = (body: object) => {
      if (this.#closed) return;
      const frame = JSON.stringify({ jsonrpc: "2.0", id, ...body });
      if (new TextEncoder().encode(frame).length > HOST_LIMITS.frameBytes)
        throw new HostError("LIMIT_EXCEEDED", "Reverse response too large");
      this.socket.send(frame);
    };
    try {
      if (this.#activeReverse > HOST_LIMITS.concurrentRequests) throw new HostError("LIMIT_EXCEEDED", "Busy", true);
      if (!this.#reverse || !isPeerRequest(params)) throw new HostError("FORBIDDEN", "Invalid peer request");
      reply({ result: await this.#reverse(params) });
    } catch (e) {
      const error = e instanceof HostError
        ? { code: -32000, message: e.message, data: { kind: e.kind, retryable: e.retryable } }
        : { code: -32603, message: "Peer operation failed" };
      reply({ error });
    } finally { this.#activeReverse--; }
  }
  #closed = false;
  #hello: HostHello | undefined;
  #incoming: Promise<void> = Promise.resolve();
  constructor(private readonly socket: HostSocket, private readonly timeoutMs = 30_000, private readonly programVersion = "0.1.0", private readonly offered: HostCapabilities = {}) {
    socket.addEventListener("message", this.#message);
    socket.addEventListener("close", this.#disconnect);
    socket.addEventListener("error", this.#disconnect);
  }
  get hello(): HostHello | undefined { return this.#hello; }
  supports(method: HostMethod, version = 1): boolean { return this.#hello?.capabilities[method] === version; }
  async authenticate(input: { expectedHostId?: string; localToken: string } | { expectedHostId?: string; token: string } | { expectedHostId?: string; code: string; name: string }, serviceHostId?: string): Promise<{ hostId: string; deviceId: string; token?: string }> {
    const hello = await this.call("host.hello", { protocol: HOST_PROTOCOL, programVersion: this.programVersion, capabilities: this.offered, ...(serviceHostId ? {serviceHostId} : {}) });
    if (!validHello(hello)) { this.close(); throw new HostError("INCOMPATIBLE_PROTOCOL", "Invalid Host handshake"); }
    if (input.expectedHostId && input.expectedHostId !== hello.hostId) { this.close(); throw new HostError("FORBIDDEN", "Host identity changed; pair explicitly with the new Host"); }
    this.#hello = hello;
    const result = "localToken" in input ? await this.call("auth.local", { token: input.localToken }) : await this.call("token" in input ? "auth.resume" : "auth.pair", "token" in input ? { token: input.token } : { code: input.code, name: input.name });
    if (!isRecord(result) || result.hostId !== hello.hostId || typeof result.deviceId !== "string" || ("code" in input && typeof result.token !== "string")) { this.close(); throw new HostError("INCOMPATIBLE_PROTOCOL", "Invalid authentication response"); }
    return { hostId: result.hostId, deviceId: result.deviceId, ...(typeof result.token === "string" ? { token: result.token } : {}) };
  }
  /** The observation scope stays local, including when a delta immediately follows the reply. */
  call(method: HostMethod, params: Readonly<Record<string, unknown>> = {}, scope?: symbol, route?: Route): Promise<unknown> {
    if (this.#closed || this.socket.readyState !== 1) return Promise.reject(new HostDisconnectedError());
    if (this.#hello && !route?.targetHostId && !this.supports(method)) return Promise.reject(new HostError("MISSING_CAPABILITY", "没有这个能力"));
    if (this.#pending.size >= 32) return Promise.reject(new HostError("LIMIT_EXCEEDED", "Too many pending requests", true));
    let timeoutMs = this.timeoutMs;
    if (!route && (method === "computerUse.select" || method === "computerUse.resume")) {
      // Both await up to 30 s of Host checks. Reserve 15 s for admission, IPC and cleanup.
      const pickerMs = method === "computerUse.select" ? 120_000 : 0;
      timeoutMs = Math.max(timeoutMs, 30_000 + pickerMs + 15_000);
    } else if (method === "peer.request" && isPeerRequest(params)) timeoutMs = peerRequestTimeout(params);
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(method === "peer.request"
          ? new HostError("MAINTENANCE", "Peer acknowledgement unknown", true)
          : new Error("Host request timed out; mutation acknowledgement may be unknown"));
      }, timeoutMs);
      this.#pending.set(id, { method, params, scope, targetHostId: route?.targetHostId, resolve, reject, timer });
      try { this.socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params, targetHostId: route?.targetHostId, forwarded: route?.forwarded })); }
      catch (error) { this.#pending.delete(id); clearTimeout(timer); reject(error); }
    });
  }
  subscribe(listener: (event: HostEvent, scope?: symbol) => void): () => void { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }
  #message = (event: { data?: unknown }) => {
    let value: unknown;
    try { value = JSON.parse(String(event.data)); } catch { this.close(); return; }
    for (const item of Array.isArray(value) ? value : [value]) {
      if (!isRecord(item) || item.jsonrpc !== "2.0") { this.close(); return; }
      if (item.method === "host.payload" || item.method === "host.event") {
        // Page replies remain immediately dispatchable while notifications preserve wire order.
        this.#incoming = this.#incoming.then(async () => {
          if (this.#closed) return;
          if (item.method === "host.payload") {
            const restored = await this.#readPayload(item.params);
            for (const part of Array.isArray(restored) ? restored : [restored]) this.#accept(part);
          } else this.#accept(item);
        }).catch(() => { this.close(); });
      } else this.#accept(item);
    }
  };
  async #readPayload(ref: unknown): Promise<unknown> {
    if (!isRecord(ref) || typeof ref.id !== "string" || ref.id.length > 128 || !Number.isSafeInteger(ref.parts) || !Number.isSafeInteger(ref.characters)
      || Number(ref.parts) < 1 || Number(ref.parts) > 256 || Number(ref.characters) < 1 || Number(ref.characters) > 8 * 1024 * 1024) throw new Error("Invalid paged Host response");
    const parts: string[] = [];
    for (let offset = 0; offset < Number(ref.parts); offset += 4) {
      const batch = await Promise.all(Array.from({ length: Math.min(4, Number(ref.parts) - offset) }, async (_, index) => {
        const part = offset + index;
        const value = await this.call("payloads.read", { payloadId: ref.id, part });
        if (!isRecord(value) || value.id !== ref.id || value.part !== part || value.parts !== ref.parts || typeof value.text !== "string" || value.text.length > 32768) throw new Error("Invalid Host response page");
        return value.text;
      }));
      parts.push(...batch);
    }
    const json = parts.join("");
    if (json.length !== ref.characters) throw new Error("Incomplete Host response");
    return JSON.parse(json);
  }
  #advance({ epoch, subscriptionId, generation, cursor, sourceHostId, sourceEpoch }: HostObservationPosition, scope?: symbol): void {
    this.#positions.set(subscriptionId, { scope, epoch, subscriptionId, generation, cursor, sourceHostId, sourceEpoch });
  }
  #accept(item: unknown): void {
    if (!isRecord(item) || item.jsonrpc !== "2.0" || item.method === "host.payload") { this.close(); return; }
    if (item.method === "peer.request" && typeof item.id === "string" && item.id.length <= 128) {
      void this.#answerPeer(item.id, item.params).catch(() => this.close());
      return;
    }
    if (item.method === "host.event" && isRecord(item.params)) {
      const event = item.params;
      if (!this.#hello || !notification(event, this.#hello.epoch) ||
          event.sourceHostId !== this.#hello.hostId || event.sourceEpoch !== this.#hello.epoch ||
          !matches(this.#positions.get(event.subscriptionId), event)) return;
      // The inner subscription advances independently of the transport subscription.
      // Validate both before committing either cursor.
      if (event.value.kind === "hostEvent") {
        const inner = event.value.payload.event;
        if (inner.subscriptionId === event.subscriptionId || !matches(this.#positions.get(inner.subscriptionId), inner, inner.value.kind === "resync-required")) return;
        if (inner.value.kind === "resync-required") this.#positions.delete(inner.subscriptionId);
        else this.#advance(inner);
      }
      const scope = this.#positions.get(event.subscriptionId)?.scope;
      if (event.value.kind === "resync-required") this.#positions.delete(event.subscriptionId);
      else this.#advance(event, scope);
      for (const listener of this.#listeners) { try { listener(event, scope); } catch { /* observer */ } }
      return;
    }
    if ("method" in item || typeof item.id !== "number") return;
    const pending = this.#pending.get(item.id); if (!pending) return;
    this.#pending.delete(item.id); clearTimeout(pending.timer);
    if (isRecord(item.error)) {
      const message = typeof item.error.message === "string" ? item.error.message : "Host request failed";
      const data = item.error.data;
      pending.reject(isRecord(data) && errorKind(data.kind)
        ? new HostError(data.kind, message, data.retryable === true, attachmentRejection(data.attachment))
        : new Error(message));
    } else if ("result" in item) {
      const { method, params, targetHostId } = pending;
      if (!validSessionHistoryResult(method, item.result)) {
        pending.reject(new HostError("INCOMPATIBLE_PROTOCOL", "Invalid session history generation")); return;
      }
      if (this.#hello && (method === "host.observe" || method === "sessions.observe")) {
        const p = item.result;
        if (!positioned(p, this.#hello.epoch) || p.sourceHostId !== (targetHostId ?? this.#hello.hostId) ||
          (!targetHostId && p.sourceEpoch !== this.#hello.epoch)) {
          pending.reject(new HostError("INCOMPATIBLE_PROTOCOL", "Invalid subscription source")); return;
        }
        const current = this.#positions.get(p.subscriptionId);
        if (current && (current.sourceHostId !== p.sourceHostId || current.generation >= p.generation)) {
          pending.reject(new HostError("CONFLICT", "Stale subscription snapshot", true)); return;
        }
        this.#advance(p, pending.scope);
      } else if ((method === "host.unobserve" || method === "sessions.unobserve") && typeof params.subscriptionId === "string") {
        const current = this.#positions.get(params.subscriptionId);
        if (current && current.sourceHostId === (targetHostId ?? this.#hello?.hostId)
          && (!targetHostId || current.generation === params.generation)) this.#positions.delete(params.subscriptionId);
      }
      pending.resolve(item.result);
    }
    else pending.reject(new Error("Invalid Host response"));
  }
  #disconnect = () => {
    if (this.#closed) return;
    this.#closed = true; this.#reverse = undefined;
    for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(new HostDisconnectedError()); }
    this.#positions.clear(); this.#pending.clear(); this.#listeners.clear();
    this.socket.removeEventListener("message", this.#message); this.socket.removeEventListener("close", this.#disconnect); this.socket.removeEventListener("error", this.#disconnect);
  };
  close(): void { this.#disconnect(); this.socket.close(1000, "Client closed"); }
}
