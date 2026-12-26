import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket = require("ws");
import { acquireDesktopLauncher, readHostOwner, verifyHostOwner } from "@actspace/host-lock";
import { HostClient } from "@actspace/client/host";
import { HOST_METHODS, HOST_LIMITS, isHostForwardMethod, isRecord, type DesktopHostStart, type DesktopHostStartupResult,
  type HostEvent, type HostHello, type HostMethod, type HostParams, type HostResult } from "@actspace/shared/host-protocol";
import type { HostCallHandler, LocalServiceNotice } from "@actspace/shared/desktop-bridge";
import { timedCall } from "./resource-monitor/call-latency";

type Listening = Extract<DesktopHostStartupResult, { kind: "listening" }>;
type Instance = { child: ChildProcess; done: Promise<void>; ready?: Listening; token: string; restarting?: boolean };
type Options = {
  entry: string; home: string; desktopRoot: string; version: string; windowsSandboxPath?: string; nono?: string; python?: string; uv?: string;
  /** See serviceInspectPort. */
  inspectPort?: number;
  onEvent(event: HostEvent): void; onConnected(hello: HostHello): Promise<void>;
  onDisconnected(): void; onFailure(message: string): void;
  retryBusyLauncher?(): Promise<boolean>;
  onLocalServiceNotice?(value: LocalServiceNotice): void;
  /** Every finished call and how long it took. Called on each request: must stay constant work. */
  onCall?(method: string, durationMs: number, ok: boolean): void;
};
export interface Transport {
  call(method: HostMethod, params: Readonly<Record<string, unknown>>, targetHostId?: string): Promise<unknown>;
}

/**
 * Development only: the loopback port on which the local service opens its Node inspector, for the
 * memory recorder (docs/tools/heap-monitor/README.md). Whoever connects there can run code in the
 * service, so a packaged app never opens it, whatever the value.
 */
export function serviceInspectPort(value: string | undefined, packaged: boolean): number | undefined {
  if (packaged || !value || !/^\d{1,5}$/.test(value)) return undefined;
  const port = Number(value);
  return port >= 1 && port <= 65535 ? port : undefined;
}

/** The only wire boundary. HostClient validates handshake, source and notification positions. */
export class DesktopRpc {
  constructor(readonly transport: Transport) {}
  request<M extends HostMethod>(method: M, params: HostParams<M>, hostId = ""): Promise<HostResult<M>> {
    return this.exchange(method, { ...params }, hostId);
  }
  forward: HostCallHandler<void> = async input => {
    if (!input.hostId) throw new Error("缺少目标服务");
    return this.exchange(input.method, { ...input.params }, input.hostId);
  };
  private async exchange<T>(method: HostMethod, params: Readonly<Record<string, unknown>>, hostId = ""): Promise<T> {
    if (hostId && !isHostForwardMethod(method)) throw new Error("该操作仅限本机");
    const value = await (hostId ? this.transport.call(method, params, hostId) : this.transport.call(method, params));
    if (value === undefined) throw new Error("服务响应缺失");
    return value as T;
  }
  private readonly pending = new Map<string, { timer?: NodeJS.Timeout }>();
  cancelStop(key: string) {
    clearTimeout(this.pending.get(key)?.timer);
    this.pending.delete(key);
  }
  disconnected() {
    for (const key of this.pending.keys()) this.cancelStop(key);
  }
  /** Report the first result to the caller, but retain failed stops until acknowledged.
   * Re-watching a named stream or losing the socket invalidates its pending stop. */
  stop<T>(key: string, send: () => Promise<T>, remote = false): Promise<T> {
    this.cancelStop(key);
    const record: { timer?: NodeJS.Timeout } = {};
    this.pending.set(key, record);
    const attempt = async (delay: number): Promise<T> => {
      let done = false;
      try {
        const value = await send();
        done = !isRecord(value) || value.ok !== false;
        return value;
      } catch (error) {
        // The proxy no longer has this link or generation.
        done = remote && isRecord(error) && (error.kind === "NOT_FOUND" || error.kind === "FORBIDDEN");
        throw error;
      } finally {
        if (this.pending.get(key) === record) {
          if (done) this.pending.delete(key);
          else record.timer = setTimeout(() => void attempt(Math.min(5000, delay * 2)).catch(() => {}), delay).unref();
        }
      }
    };
    return attempt(100);
  }
  async release(hostId: string, { subscriptionId, generation }: ListeningPosition, method: "host.unobserve" | "sessions.unobserve" = "sessions.unobserve") {
    const key = JSON.stringify([hostId, method, subscriptionId, generation]);
    await this.stop(key, async () => {
      if (hostId) return this.forward({ hostId, method, params: { subscriptionId, generation } });
      return this.request(method, { subscriptionId });
    }, !!hostId);
  }
}
type ListeningPosition = { subscriptionId: string; generation: number };

export class DesktopService implements Transport {
  private lease?: Awaited<ReturnType<typeof acquireDesktopLauncher>>;
  private instance?: Instance;
  private client?: HostClient;
  private reconnect?: NodeJS.Timeout;
  private startupRetry?: { resolve(): void; reject(error: Error): void };
  private failed = false;
  private stopped = false;
  private failures = 0;
  private stable?: NodeJS.Timeout;
  private failure = "服务尚未连接";
  private connectedOnce = false;
  private notice: LocalServiceNotice = null;
  constructor(private readonly options: Options) {}
  get hello() { return this.client?.hello; }
  get localServiceNotice() { return this.notice; }
  private showNotice(value: LocalServiceNotice) {
    if (this.stopped || this.notice === value) return;
    this.notice = value;
    this.options.onLocalServiceNotice?.(value);
  }
  retryLocalService() {
    // Reuse the launcher lease and the same bounded retry path. Never replace a
    // writer that hasn't exited or start another attempt on a second click.
    if (this.stopped || !this.failed || !this.lease || this.notice !== "unavailable" || this.client) return;
    this.failed = false;
    this.failures = 0;
    this.showNotice("reconnecting");
    this.retry();
  }
  async call(method: HostMethod, params: Readonly<Record<string, unknown>>, targetHostId?: string) {
    if (!this.client) throw new Error(this.failure);
    const instance = this.instance;
    // A call relayed to another machine also waits on the network; keep the two apart in the record.
    const result = await timedCall(this.options.onCall, targetHostId ? `${method}（远程）` : method,
      this.client.call(method, params, undefined, targetHostId ? { targetHostId } : undefined));
    if (method === "host.restart" && instance && this.instance === instance &&
        result && typeof result === "object" && "accepted" in result && result.accepted === true) {
      instance.restarting = true;
      this.failure = "服务正在重启";
    }
    return result;
  }
  async start() {
    // Keep bootstrap pending while a previous desktop is shutting down. The
    // owner must release its lease before this process can launch a Host.
    for (;;) {
      if (this.stopped) return;
      try { this.lease = await acquireDesktopLauncher(this.options.home); break; }
      catch (error) {
        if (this.stopped) return;
        if (this.options.retryBusyLauncher && error instanceof Error && "code" in error && error.code === "SESSION_WRITER_LOCKED") {
          if (await this.options.retryBusyLauncher()) continue;
          throw new Error("已取消启动。");
        }
        this.failure = error instanceof Error ? error.message : String(error);
        this.options.onFailure(this.failure);
        throw error;
      }
    }
    if (this.stopped) { await this.lease.dispose(); return; }
    try { await this.launch(); }
    catch (error) {
      // The child's exit schedules a retry. Keep bootstrap pending so the renderer
      // reads the actual profile, models and sessions once a replacement is ready.
      if (this.stopped || (!this.instance && !this.reconnect)) throw error;
      await new Promise<void>((resolve, reject) => { this.startupRetry = { resolve, reject }; });
    }
  }
  private async launch() {
    const { entry, home, desktopRoot, windowsSandboxPath, nono, python, uv, inspectPort } = this.options;
    const root = await realpath(home);
    if (this.stopped) return;
    const inspect = inspectPort ? [`--inspect=127.0.0.1:${inspectPort}`] : [];
    const child = spawn(process.execPath, [...inspect, entry, "host", "serve", "--desktop", "--replace", "--config", join(root, "host.json")], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", ACTSPACE_HOME: root, ACTSPACE_DESKTOP_DATA_DIR: desktopRoot,
        ACTSPACE_WINDOWS_SANDBOX_PATH: windowsSandboxPath, ACTSPACE_NONO_PATH: nono, ACTSPACE_PYTHON_RUNTIME: python, ...(uv ? { ACTSPACE_UV_PATH: uv } : {}) },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const done = new Promise<void>(resolve => {
      child.once("exit", () => resolve());
      child.once("error", () => { if (!child.pid) resolve(); });
    });
    const instance: Instance = { child, done, token: randomBytes(48).toString("base64url") };
    this.instance = instance;
    const timer = AbortSignal.timeout(60_000);
    try {
      const message = await new Promise<DesktopHostStartupResult>((resolve, reject) => {
        child.once("message", resolve);
        child.once("error", reject);
        void done.then(() => reject(new Error("服务在就绪前退出")));
        timer.addEventListener("abort", () => reject(new Error("服务启动超时")), { once: true });
        child.send({ kind: "start", token: instance.token } satisfies DesktopHostStart, error => { if (error) reject(error); });
      });
      if (message.kind === "failed") throw new Error(message.failure.message);
      if (message.kind !== "listening" || !["127.0.0.1", "::1"].includes(message.address) ||
          !Number.isSafeInteger(message.port) || message.port < 1 || message.port > 65535 || !message.epoch ||
          message.owner.launch !== "desktop" || message.owner.pid !== child.pid || message.owner.dataRoot !== root ||
          !await verifyHostOwner(message.owner)) throw new Error("服务进程身份不符");
      instance.ready = message;
      if (!this.stopped) await this.connect(instance, message);
    } catch (error) {
      this.failure = error instanceof Error ? error.message : String(error);
      this.disconnect();
      if (child.connected) child.disconnect();
      // Only exit may release the writer slot. A broken child can ignore IPC
      // shutdown, in which case waiting indefinitely would strand the first window.
      if (!this.stopped) {
        const deadline = setTimeout(() => {
          if (this.instance === instance) this.reportFailure("本机服务启动失败，原进程仍未退出。请关闭 ActSpace 后重试。", true);
        }, 15_000);
        void done.then(() => clearTimeout(deadline));
      }
      throw error;
    } finally {
      void done.then(() => {
        if (this.instance !== instance) return;
        this.instance = undefined;
        this.disconnect();
        if (this.notice === "waiting-for-exit") this.showNotice("unavailable");
        if (instance.restarting) this.failures = 0;
        this.retry();
      });
    }
  }
  private async connect(instance: Instance, ready: Listening) {
    const socket = new WebSocket(`ws://${ready.address === "::1" ? "[::1]" : ready.address}:${ready.port}/rpc`, {
      // On a cold Windows start the Host can still be restoring work after listening.
      maxPayload: HOST_LIMITS.frameBytes, handshakeTimeout: 30_000, perMessageDeflate: false,
    });
    const client = new HostClient({
      get readyState() { return socket.readyState; },
      send: data => socket.send(data), close: (code, reason) => socket.close(code, reason),
      addEventListener(type, listener) {
        if (type === "message" || type === "close") socket.addEventListener(type, listener);
        else if (type === "error") socket.on(type, listener);
      },
      removeEventListener(type, listener) {
        if (type === "message" || type === "close") socket.removeEventListener(type, listener);
        else if (type === "error") socket.off(type, listener);
      },
    }, 30_000, this.options.version, Object.fromEntries(HOST_METHODS.map(name => [name, 1])));
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
        socket.once("close", () => reject(new Error("服务已断开")));
      });
      await client.authenticate({ localToken: instance.token });
      if (this.stopped || this.instance !== instance || !client.hello || client.hello.epoch !== ready.epoch ||
        client.hello.state !== ready.state || socket.readyState !== WebSocket.OPEN) throw new Error("服务握手不符");
      this.client = client;
      socket.once("close", () => {
        if (this.client !== client) return;
        this.disconnect();
        // After an acknowledged restart the old listener is gone. Wait for the writer to exit.
        if (!instance.restarting) this.retry();
      });
      client.subscribe(event => { if (this.client === client) this.options.onEvent(event); });
      await this.options.onConnected(client.hello);
      if (this.client !== client || this.stopped) throw new Error("服务已断开");
      this.connectedOnce = true;
      this.failure = "本机服务已断开";
      this.showNotice(null);
      this.startupRetry?.resolve();
      this.startupRetry = undefined;
      this.stable = setTimeout(() => { this.failures = 0; }, 30_000);
    } catch (error) { client.close(); throw error; }
  }
  private disconnect() {
    clearTimeout(this.stable);
    const old = this.client;
    this.client = undefined;
    old?.close();
    if (old) this.options.onDisconnected();
    if (old && this.connectedOnce && !this.failed) this.showNotice("reconnecting");
  }
  private reportFailure(message: string, waitingForExit = false) {
    if (this.stopped || this.failed) return;
    this.failed = true;
    clearTimeout(this.reconnect);
    this.reconnect = undefined;
    this.failure = message;
    this.startupRetry?.reject(new Error(message));
    this.startupRetry = undefined;
    if (this.connectedOnce && this.options.onLocalServiceNotice) {
      this.showNotice(waitingForExit ? "waiting-for-exit" : "unavailable");
    } else this.options.onFailure(message);
  }
  private retry() {
    if (this.stopped || this.reconnect || this.failed || this.client || (this.instance && !this.instance.ready)) return;
    if (++this.failures > 3) { this.reportFailure(this.failure); return; }
    this.reconnect = setTimeout(() => {
      this.reconnect = undefined;
      const current = this.instance;
      const attempt = current?.ready ? this.connect(current, current.ready) : this.launch();
      void attempt.catch(error => {
        if (current !== this.instance) return; // An exited child schedules its own retry.
        this.failure = error.message;
        this.retry();
      });
    }, this.failures * 500);
  }
  async stop(startedAt = performance.now()) {
    this.stopped = true;
    this.startupRetry?.reject(new Error("服务在就绪前退出"));
    this.startupRetry = undefined;
    clearTimeout(this.reconnect);
    clearTimeout(this.stable);
    const instance = this.instance;
    if (instance) {
      const { child, done } = instance;
      const deadline = setTimeout(async () => {
        const owner = instance.ready?.owner ?? await readHostOwner(this.options.home).catch(() => undefined);
        if (owner?.launch === "desktop" && child.pid === owner.pid && await verifyHostOwner(owner).catch(() => false) && this.instance === instance)
          child.kill("SIGKILL");
      }, Math.max(0, 15_000 - (performance.now() - startedAt)));
      const disconnect = () => { if (child.connected) child.disconnect(); };
      if (this.hello) void Promise.race([this.call("host.shutdown", { reason: "quit", epoch: this.hello.epoch }), delay(1500)]).then(disconnect, disconnect);
      else disconnect();
      await done;
      clearTimeout(deadline);
    }
    this.disconnect();
    await this.lease?.dispose();
  }
}
