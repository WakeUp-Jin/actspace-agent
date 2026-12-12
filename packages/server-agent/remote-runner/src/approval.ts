import { coreEvent, type ApprovalDecision, type ApprovalRequest, type CoreEventDataMap } from "@actspace/shared/runtime-v2";
import type { RemoteApprovalPort, RemoteSession } from "./types.js";

/** 写进日志的数据必须是纯 JSON，值是 undefined 的字段也会被拒。 */
function plain<T>(data: T): T {
  // perf-allow: one approval request or decision, not a per-request path.
  return JSON.parse(JSON.stringify(data)) as T;
}

type Pending = { readonly controller: AbortController; readonly request: ApprovalRequest };

export type ApprovalMirrorOptions = {
  readonly session: RemoteSession;
  readonly port: RemoteApprovalPort | undefined;
  readonly hostId: string;
  readonly hostName: string;
  readonly agentId: string;
  readonly agentRunId: string;
  /** 把用户在本机托盘里的决定转给服务器；连不上时 reject，决定留着等重连。 */
  readonly decide: (requestId: string, kind: "once" | "deny") => Promise<void>;
  readonly signal: AbortSignal;
  readonly onError?: (error: unknown) => void;
};

/**
 * 服务器上的审批（规范第 10 节）：服务器那边挂起一条审批，这里在本机会话里写一条「等审批」，走现有的审批通道，
 * 成员状态因此变成「等你决定」、托盘里列得出（请求带服务器标签）。用户在托盘里决定后转给服务器；服务器那边先决定了
 * （自己的自动审批、别处的决定、超时），这里撤掉本机的等待并照写一条「已决定」。
 * 只有同意这一次和拒绝：服务器按自己的上限压权限，本机不替它记授权。
 */
export class ApprovalMirror {
  readonly #pending = new Map<string, Pending>();
  readonly #undelivered = new Map<string, "once" | "deny">();
  #closed = false;

  constructor(private readonly options: ApprovalMirrorOptions) {}

  /** 服务器日志里出现一条 `permission/asked`。 */
  async asked(remote: ApprovalRequest, alreadyWritten: boolean): Promise<void> {
    if (this.#closed || this.#pending.has(remote.requestId)) return;
    const { session, hostId, hostName, agentId, agentRunId } = this.options;
    const request: ApprovalRequest = {
      ...remote,
      sessionId: session.header.sessionId,
      agentRunId,
      agentId,
      grantSuggestions: [],
      supportedLifetimes: ["once"],
      origin: { serverId: hostId, serverName: hostName, tool: remote.toolName },
    };
    const controller = new AbortController();
    this.#pending.set(remote.requestId, { controller, request });
    if (!alreadyWritten) await this.#append("permission/asked", request);
    const broker = this.options.port?.broker;
    if (broker === undefined) return;
    void this.#ask(request, controller, broker);
  }

  async #ask(request: ApprovalRequest, controller: AbortController, broker: NonNullable<RemoteApprovalPort["broker"]>): Promise<void> {
    let decision: ApprovalDecision;
    try {
      decision = await broker(request, AbortSignal.any([controller.signal, this.options.signal]));
    } catch { return; }
    if (controller.signal.aborted || this.options.signal.aborted) return;
    const kind = decision.kind === "deny" ? "deny" : "once";
    await this.#deliver(request.requestId, kind);
  }

  async #deliver(requestId: string, kind: "once" | "deny"): Promise<void> {
    try {
      await this.options.decide(requestId, kind);
      this.#undelivered.delete(requestId);
    } catch (error) {
      // 连不上：决定先记着，连回来时再发。
      this.#undelivered.set(requestId, kind);
      this.options.onError?.(error);
    }
  }

  /** 连回来后把断线期间用户已经做的决定发出去。 */
  async flush(): Promise<void> {
    for (const [requestId, kind] of [...this.#undelivered]) if (this.#pending.has(requestId)) await this.#deliver(requestId, kind);
  }

  /** 服务器日志里出现一条 `permission/decided`：撤掉本机的等待，照写。 */
  async decided(remote: ApprovalDecision, alreadyWritten: boolean): Promise<void> {
    const pending = this.#pending.get(remote.requestId);
    this.#pending.delete(remote.requestId);
    this.#undelivered.delete(remote.requestId);
    pending?.controller.abort("decided-remotely");
    if (alreadyWritten) return;
    // 没见过它的 asked（早于这一轮开始）就不补写：本机日志里没有对应的请求。
    if (pending === undefined) return;
    await this.#append("permission/decided", remote as CoreEventDataMap["permission/decided"]);
  }

  /** 这一轮结束：还挂着的撤掉（服务器那头的审批留给它自己超时），不写「已决定」，由调用方先收尾。 */
  async close(code: "aborted" | "failed"): Promise<void> {
    this.#closed = true;
    for (const [requestId, pending] of this.#pending) {
      pending.controller.abort("turn-ended");
      await this.#append("permission/decided", { requestId, kind: "deny", code: code === "aborted" ? "aborted" : "broker-unavailable", decidedAt: new Date().toISOString() }).catch(() => undefined);
    }
    this.#pending.clear();
    this.#undelivered.clear();
  }

  get size(): number { return this.#pending.size; }

  async #append<T extends "permission/asked" | "permission/decided">(type: T, data: CoreEventDataMap[T]): Promise<void> {
    await this.options.session.append(coreEvent(type, plain(data)));
    await this.options.session.flush();
  }
}
