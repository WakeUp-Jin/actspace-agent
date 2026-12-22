import { createServer as createHttpServer, type Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { randomUUID } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { HOST_PROTOCOL, HOST_LIMITS, isHostMethod, type HostCapabilities, HostError, HostRequestError, isRecord, parseHostRequest, stringParam, integerParam, type HostMethod, type HostHello } from "@actspace/shared/host-protocol";
import { ReverseRequests } from "./reverse.js";
import type { PeerIdentity, PeerRequest } from "@actspace/shared/host-protocol";
import { HostPayloads } from "./payloads.js";
import type { HostAuth } from "./auth.js";
import { createStaticHandler } from "./static.js";
export interface HostRequestContext {
  /** Set only by this gateway after a successful local-token handshake. */
  readonly localDesktop?: true;
  readonly peer?: PeerIdentity;
  readonly reverse?: (request: PeerRequest) => Promise<unknown>;
  readonly targetHostId?: string;
  readonly forwarded?: true;
  readonly deviceId: string;
  readonly connectionId: string;
  /** Notifications are authenticated again at send time. */
  notify(method: string, params: unknown): void;
  onClose(cleanup: () => void): void;
  close?(): void;
  afterReply(operation: () => void): void;
}
export interface HostGatewayOptions {
  readonly auth: HostAuth;
  readonly epoch?: string;
  readonly programVersion?: string;
  readonly capabilities?: () => HostCapabilities;
  /** Only the dedicated desktop gateway has this port. */
  readonly localToken?: string;
  readonly address?: string;
  readonly port?: number;
  readonly tls?: { key: string; cert: string };
  readonly allowedOrigins?: readonly string[];
  readonly webRoot?: string;
  readonly state: () => HostHello["state"];
  readonly dispatch: (method: HostMethod, params: Readonly<Record<string, unknown>>, context: HostRequestContext) => Promise<unknown>;
  /** Called for a failure the device only sees as "Host operation failed". */
  readonly onFailure?: (method: string, error: unknown) => void;
  /** 一台设备的第一条已认证连接建立。 */
  readonly canShareTools?: (id: string) => boolean;
  readonly onDeviceConnected?: (deviceId: string) => void;
  /** 一台设备的最后一条连接断开（断线重连时先收到它再收到 `onDeviceConnected`）。 */
  readonly onDeviceDisconnected?: (deviceId: string) => void;
}
export function isAllowedOrigin(origin: string, options: { allowedOrigins?: readonly string[]; loopback: boolean }): boolean {
  if (options.allowedOrigins?.includes("*")) return true;
  if (options.allowedOrigins?.includes(origin)) return true;
  if (!options.loopback) return false;
  try { const url = new URL(origin); return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname); } catch { return false; }
}
/** Transport owns sockets and subscriptions only. Never receives a Run cancellation signal. */
export class HostGateway {
  readonly epoch: string;
  readonly #http: Server;
  readonly #ws = new WebSocketServer({ noServer: true, maxPayload: HOST_LIMITS.frameBytes, perMessageDeflate: false });
  #heartbeat: ReturnType<typeof setInterval> | undefined;
  #unsubscribe: (() => void) | undefined;
  readonly #devices = new Map<WebSocket, string>();
  constructor(private readonly options: HostGatewayOptions) {
    this.epoch = options.epoch ?? randomUUID();
    this.#http = options.tls ? createHttpsServer(options.tls) : createHttpServer();
    const serveStatic = options.webRoot ? createStaticHandler(options.webRoot) : undefined, loopback = !options.tls;
    this.#http.on("request", (request, response) => { if (serveStatic) serveStatic(request, response); else { response.writeHead(404); response.end(); } });
    this.#http.on("upgrade", (request, socket, head) => {
      if (request.url !== "/rpc" || (request.headers.origin !== undefined && !isAllowedOrigin(request.headers.origin, { allowedOrigins: options.allowedOrigins, loopback }))) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return;
      }
      this.#ws.handleUpgrade(request, socket, head, ws => this.#connect(ws, request.socket.remoteAddress ?? "unknown"));
    });
  }
  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.#http.once("error", reject);
      this.#http.listen(this.options.port ?? 4317, this.options.address ?? "127.0.0.1", () => { this.#http.off("error", reject); resolve(); });
    });
    this.#unsubscribe = this.options.auth.onRevoke(id => { for (const [ws, device] of this.#devices) if (device === id) ws.close(4003, "Device revoked"); });
    this.#heartbeat = setInterval(() => { for (const ws of this.#ws.clients) ws.ping(); }, 20_000);
    this.#heartbeat.unref();
    return (this.#http.address() as { port: number }).port;
  }
  async close(): Promise<void> {
    clearInterval(this.#heartbeat); this.#unsubscribe?.();
    for (const ws of this.#ws.clients) ws.terminate();
    await new Promise<void>(resolve => this.#ws.close(() => resolve()));
    await new Promise<void>((resolve, reject) => this.#http.close(error => error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve()));
  }
  #announce(deviceId: string, change: "connected" | "disconnected") {
    const others = [...this.#devices.values()].filter(id => id === deviceId).length;
    try {
      if (change === "connected" && others === 1) this.options.onDeviceConnected?.(deviceId);
      if (change === "disconnected" && others === 0) this.options.onDeviceDisconnected?.(deviceId);
    } catch (error) { this.options.onFailure?.(`device ${change}`, error); }
  }
  #connect(ws: WebSocket, source: string) {
    const connectionId = randomUUID(), cleanups = new Set<() => void>();
    const payloads = new HostPayloads();
    let helloAccepted = false;
    let serviceHostId: string | undefined;
    let deviceId: string | undefined, inflight = 0, authenticating = false, lastPong = Date.now();
    const timeout = setTimeout(() => { if (!deviceId) ws.close(4001, "Authentication required"); }, 5_000);
    const liveness = setInterval(() => { if (Date.now() - lastPong > 60_000) ws.terminate(); }, 20_000);
    liveness.unref();
    ws.on("pong", () => { lastPong = Date.now(); });
    ws.on("error", () => { ws.terminate(); });
    const send = (value: unknown) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      let json = JSON.stringify(value);
      if (Buffer.byteLength(json) > HOST_LIMITS.frameBytes) {
        try {
          const payload = payloads.retain(json);
          json = JSON.stringify({ jsonrpc: "2.0", method: "host.payload", params: payload });
        } catch { ws.close(4008, "Response paging budget exceeded"); return; }
      }
      if (ws.bufferedAmount + Buffer.byteLength(json) > 8 * 1024 * 1024) { ws.close(4008, "Resync required"); return; }
      ws.send(json);
    };
    let local = false;
    const assertAuthenticated = () => {
      if (!local) this.options.auth.assertDevice(deviceId!);
    };
    const reverse = new ReverseRequests(frame => {
      assertAuthenticated();
      if (!serviceHostId || ws.readyState !== WebSocket.OPEN) throw new HostError("MAINTENANCE", "Peer disconnected", true);
      send(frame);
    });
    const request = async (value: unknown, afterReply: (() => void)[]): Promise<unknown | undefined> => {
      if (serviceHostId && deviceId && reverse.accept(value)) return undefined;
      let id: unknown = isRecord(value) ? value.id : null;
      let method = "unparsed request";
      // JSON-RPC notifications never receive a response; mutation notifications are not executed.
      if (isRecord(value) && value.jsonrpc === "2.0" && value.id === undefined) return undefined;
      try {
        const input = parseHostRequest(value); id = input.id; method = input.method;
        let result: unknown;
        if (input.method === "host.hello") {
          const { protocol, capabilities, programVersion } = input.params;
          if (protocol !== HOST_PROTOCOL || typeof programVersion !== "string" || !programVersion.trim() || programVersion.length > 128
            || !isRecord(capabilities) || Object.entries(capabilities).some(([key, version]) => !isHostMethod(key) || !Number.isSafeInteger(version) || Number(version) < 1)) throw new HostError("INCOMPATIBLE_PROTOCOL", "Unsupported Host protocol");
          if (authenticating || deviceId) throw new HostError("CONFLICT", "Handshake already complete");
          helloAccepted = false;
          serviceHostId = input.params.serviceHostId === undefined ? undefined : stringParam(input.params, "serviceHostId", 128);
          if (serviceHostId && (this.options.localToken || serviceHostId === this.options.auth.hostId || capabilities["peer.request"] !== 1))
            throw new HostError("FORBIDDEN", "Invalid service handshake");
          helloAccepted = true;
          result = {
            protocol: HOST_PROTOCOL, hostId: this.options.auth.hostId, epoch: this.epoch, state: this.options.state(), limits: HOST_LIMITS,
            programVersion: this.options.programVersion ?? "0.1.0",
            capabilities: { ...this.options.capabilities?.(), "host.hello": 1, "payloads.read": 1,
              ...(this.options.localToken ? { "auth.local": 1 } : { "auth.pair": 1, "auth.resume": 1 }) },
          } satisfies HostHello;
        } else if (input.method === "auth.local" || input.method === "auth.pair" || input.method === "auth.resume") {
          if (!helloAccepted) throw new HostError("INCOMPATIBLE_PROTOCOL", "Complete protocol handshake before authentication");
          if (deviceId || authenticating) throw new HostError("CONFLICT", "Connection already authenticated or authentication pending");
          authenticating = true;
          try {
            if (input.method === "auth.local") {
              if (!this.options.localToken || !this.options.auth.matchesToken(stringParam(input.params, "token", 512), this.options.localToken)) {
                throw new HostError("UNAUTHENTICATED", "Invalid startup credential");
              }
              deviceId = "local-desktop";
              local = true;
              result = { hostId: this.options.auth.hostId, deviceId };
            } else if (this.options.localToken) {
              throw new HostError("FORBIDDEN", "Desktop authentication required");
            } else if (input.method === "auth.pair") {
              const paired = await this.options.auth.pair(stringParam(input.params, "code", 128), stringParam(input.params, "name", 128), source, serviceHostId);
              deviceId = paired.deviceId; result = paired;
            } else {
              const authenticated = this.options.auth.authenticate(stringParam(input.params, "token", 128), serviceHostId);
              await this.options.auth.touch(authenticated);
              deviceId = authenticated;
              result = { hostId: this.options.auth.hostId, deviceId };
            }
            if (ws.readyState === WebSocket.OPEN) { this.#devices.set(ws, deviceId); this.#announce(deviceId, "connected"); }
            clearTimeout(timeout);
          } finally { authenticating = false; }
        } else {
          if (!deviceId) throw new HostError("UNAUTHENTICATED", "Authenticate before calling Host operations");
          assertAuthenticated();
          // The paired identity owns the hop. A device cannot mark itself forwarded,
          // and a service cannot originate another hop even if it omits the flag.
          if ((input.forwarded && !serviceHostId) || (input.targetHostId !== undefined && serviceHostId))
            throw new HostError("FORBIDDEN", "Invalid forwarding authority");
          if (input.method === "payloads.read") {
            if (Object.keys(input.params).some(key => !["payloadId", "part"].includes(key))) throw new HostRequestError("Unexpected payload parameter");
            result = payloads.read(stringParam(input.params, "payloadId", 128), integerParam(input.params, "part", 1024));
          } else result = await this.options.dispatch(input.method, input.params, {
            targetHostId: input.targetHostId, forwarded: input.forwarded,
            ...(serviceHostId ? {
              peer: { hostId: serviceHostId, pairingId: deviceId, direction: "initiator" as const },
              reverse: (p: PeerRequest) => reverse.request(p),
            } : {}),
            ...(local ? { localDesktop: true as const } : {}),
            deviceId, connectionId, close: () => ws.close(4008, "Resync required"),
            notify: (method, params) => {
              try {
                assertAuthenticated();
                if (serviceHostId && isRecord(params) && isRecord(params.value) &&
                    params.value.kind === "hand-tools-changed" && !this.options.canShareTools?.(deviceId!)) return;
                send({ jsonrpc: "2.0", method, params });
              }
              catch { ws.close(4003, "Device revoked"); }
            },
            afterReply: operation => { afterReply.push(operation); },
            onClose: cleanup => { if (ws.readyState === WebSocket.OPEN) cleanups.add(cleanup); else cleanup(); },
          });
          assertAuthenticated();
        }
        return { jsonrpc: "2.0", id, result: result ?? null };
      } catch (error) {
        const validId = typeof id === "string" || typeof id === "number" ? id : null;
        if (error instanceof HostError) {
          const data = { kind: error.kind, retryable: error.retryable, ...(error.attachment ? { attachment: error.attachment } : {}) };
          return { jsonrpc: "2.0", id: validId, error: { code: -32000, message: error.message, data } };
        }
        if (error instanceof HostRequestError) return { jsonrpc: "2.0", id: validId, error: { code: error.code, message: error.message } };
        // Anything else is a Host fault. Its message can name local paths or internals, so it is reported to the operator and never to the device.
        this.options.onFailure?.(method, error);
        return { jsonrpc: "2.0", id: validId, error: { code: -32603, message: "Host operation failed" } };
      }
    };
    ws.on("message", (bytes, binary) => {
      if (binary) { ws.close(1003, "JSON frames required"); return; }
      let input: unknown;
      try { input = JSON.parse(bytes.toString()); }
      catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); return; }
      const batch = Array.isArray(input);
      const items: unknown[] = Array.isArray(input) ? input : [input];
      if (!items.length || items.length > 16) { send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid batch" } }); return; }
      if (inflight + items.length > HOST_LIMITS.concurrentRequests) { ws.close(4008, "Too many requests"); return; }
      inflight += items.length;
      const afterReply: (() => void)[] = [];
      void Promise.all(items.map(item => request(item, afterReply))).then(results => {
        const responses = results.filter(value => value !== undefined);
        if (responses.length) send(batch ? responses : responses[0]);
        for (const operation of afterReply) { try { operation(); } catch { ws.close(4008, "Observation failed"); } }
      }).finally(() => { inflight -= items.length; });
    });
    ws.on("close", () => {
      clearTimeout(timeout); clearInterval(liveness); payloads.clear(); reverse.close();
      const gone = this.#devices.get(ws); this.#devices.delete(ws);
      if (gone !== undefined) this.#announce(gone, "disconnected");
      for (const cleanup of cleanups) { try { cleanup(); } catch { /* subscriptions only */ } }
    });
  }
}

export function trustedDesktop(context: HostRequestContext): boolean {
  return context.localDesktop === true && context.deviceId === "local-desktop" && !context.forwarded &&
    context.targetHostId === undefined && !context.peer && !context.reverse;
}
