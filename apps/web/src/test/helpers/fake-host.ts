import { HOST_LIMITS, HOST_METHODS, HOST_PROTOCOL } from "@actspace/shared/host-protocol";
import type { HostSocket } from "@actspace/client/host";

type Listener = (event: { data?: unknown; code?: number }) => void;
type Request = { id: number; method: string; params: Record<string, unknown> };
export type Handler = (request: Request, socket: FakeSocket) => unknown | Promise<unknown>;
export class RpcFailure { constructor(readonly kind: string, readonly message = kind) {} }

/** 浏览器 WebSocket 的替身：请求交给 handler，返回值作为 result，抛 RpcFailure 作为 HostError。 */
export class FakeSocket implements HostSocket {
  readyState = 0;
  sourceHostId = "h1";
  sourceEpoch = "e1";
  private cursor = 0;
  private observing = false;
  private pending: (() => void)[] = [];
  readonly sent: Request[] = [];
  readonly #listeners = new Map<string, Set<Listener>>();
  constructor(readonly url: string, private readonly handler: Handler) {}
  addEventListener(type: string, listener: Listener) { (this.#listeners.get(type) ?? this.#listeners.set(type, new Set()).get(type)!).add(listener); }
  removeEventListener(type: string, listener: Listener) { this.#listeners.get(type)?.delete(listener); }
  emit(type: string, event: { data?: unknown; code?: number } = {}) { for (const listener of [...(this.#listeners.get(type) ?? [])]) listener(event); }
  open() { this.readyState = 1; this.emit("open"); }
  send(data: string) {
    const request = JSON.parse(data) as Request;
    this.sent.push(request);
    void Promise.resolve().then(() => this.handler(request, this)).then(
      result => {
        if (request.method === "host.observe" && result && typeof result === "object") {
          result = { epoch: this.sourceEpoch, generation: 1, sourceHostId: this.sourceHostId, sourceEpoch: this.sourceEpoch, cursor: 0, ...result };
          this.observing = true;
        }
        this.message({ jsonrpc: "2.0", id: request.id, result: result ?? null });
        if (this.observing) for (const deliver of this.pending.splice(0)) deliver();
      },
      error => this.message({ jsonrpc: "2.0", id: request.id, error: { code: -32000, message: error instanceof RpcFailure ? error.message : String(error), data: error instanceof RpcFailure ? { kind: error.kind } : undefined } }),
    );
  }
  message(value: unknown) { if (this.readyState === 1) this.emit("message", { data: JSON.stringify(value) }); }
  event(subscriptionId: string, value: unknown, epoch = this.sourceEpoch, cursor = ++this.cursor) {
    const deliver = () => this.message({ jsonrpc: "2.0", method: "host.event", params: {
      subscriptionId, epoch, generation: 1, sourceHostId: this.sourceHostId, sourceEpoch: epoch, cursor, value,
    } });
    if (!this.observing) this.pending.push(deliver);
    else deliver();
  }
  close(code = 1000) { if (this.readyState === 3) return; this.readyState = 3; this.emit("close", { code }); }
}

export type FakeHostOptions = { hostId?: string; epoch?: string; state?: string; role?: "hand" | "agent"; hostName?: string; pairCode?: string; resumeError?: string; refuse?: boolean; extra?: Handler };

export function fakeHostHandler(options: FakeHostOptions = {}): Handler {
  return (request, socket) => {
    socket.sourceHostId = options.hostId ?? "h1";
    socket.sourceEpoch = options.epoch ?? "e1";
    const extra = options.extra?.(request, socket);
    if (extra !== undefined) return extra;
    switch (request.method) {
      case "host.hello": return { protocol: HOST_PROTOCOL, programVersion: "fixture", capabilities: Object.fromEntries(HOST_METHODS.map(m => [m, 1])), hostId: options.hostId ?? "h1", epoch: options.epoch ?? "e1", state: options.state ?? "ready", limits: HOST_LIMITS };
      case "auth.pair": if (request.params.code !== (options.pairCode ?? "K7QDM2XP")) throw new RpcFailure("UNAUTHENTICATED", "Pairing code is invalid or expired"); return { hostId: options.hostId ?? "h1", deviceId: "d1", token: "t1" };
      case "auth.resume": if (options.resumeError) throw new RpcFailure(options.resumeError); return { hostId: options.hostId ?? "h1", deviceId: "d1" };
      case "host.describe": return { role: options.role ?? "agent", hostName: options.hostName ?? options.hostId ?? "server", platform: { os: "linux", arch: "arm64" }, state: options.state ?? "ready", workspaces: [{ id: "main", name: "Main", path: "/work/main" }], models: [{ id: "mock/mock", provider: "mock", name: "mock" }], defaultModel: "mock/mock", capabilities: {} };
      case "host.observe": return { subscriptionId: "sub-host", generation: 1, epoch: options.epoch ?? "e1", sourceHostId: options.hostId ?? "h1", sourceEpoch: options.epoch ?? "e1", cursor: 0, snapshot: { approvals: [], state: options.state ?? "ready", running: [] } };
      default: return null;
    }
  };
}

/** createSocket 工厂：记录每个 socket，默认在下一个微任务打开。 */
export function fakeSockets(handler: (url: string) => Handler, behaviour: { refuse?: () => boolean } = {}) {
  const sockets: FakeSocket[] = [];
  const create = (url: string) => {
    const socket = new FakeSocket(url, handler(url));
    sockets.push(socket);
    void Promise.resolve().then(() => (behaviour.refuse?.() ? socket.close(1006) : socket.open()));
    return socket;
  };
  return { sockets, create, last: () => sockets[sockets.length - 1] };
}

/** 多台服务器共用一个工厂，按 URL 找到各自可动态更新的配置。 */
export function fakeHosts(initial: Readonly<Record<string, FakeHostOptions>>) {
  const options = new Map(Object.entries(initial));
  const factory = fakeSockets(url => (request, socket) => {
    const current = options.get(url);
    if (!current || current.refuse) { socket.close(1006); return; }
    return fakeHostHandler(current)(request, socket);
  }, { refuse: () => false });
  return { ...factory, options, forHost: (hostId: string) => factory.sockets.filter(socket => options.get(socket.url)?.hostId === hostId) };
}
