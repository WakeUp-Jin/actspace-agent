import { randomUUID } from "node:crypto";
import { DESK_CALL_TIMEOUT_MS, HostError, type DeskCall, type DeskCallMethod, type DeskPendingResult, type DeskReplyParams, type SpaceTurnContext } from "@actspace/shared/host-protocol";

/** 电脑调用没有拿到结果：`code` 是 `OFFLINE`（没有电脑订阅）、`TIMEOUT`、`ABORTED`，或电脑自己回的错误码。 */
export class DeskCallError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "DeskCallError"; }
}
/** 一次电脑调用最长等多久：`send_file` 按文件大小放宽，也不超过这个数。 */
export const DESK_CALL_MAX_TIMEOUT_MS = 10 * 60_000;
/** 每个会话最多记几条每轮上下文，超出时丢最久没动的。 */
const TURN_CONTEXT_LIMIT = 256;

type Pending = { readonly call: DeskCall; readonly settle: (outcome: { readonly result: unknown } | { readonly error: DeskCallError }) => void };
export type HostDeskOptions = {
  /** 这台服务器上有没有桌面端订阅着 `host` 主题。 */
  online(): boolean;
  /** 有新的电脑调用：推 `kind: "desk-calls"` 到 `host` 主题。 */
  publish(calls: readonly DeskCall[]): void;
  now?(): number;
};

/**
 * 反向通道：服务器上的工具向电脑要结果。照 `HostApprovalBroker` 做成「挂起、等回答、超时或取消时了结」。
 * 电脑不在线立即失败，不排队；调用记着发起它的远程会话，电脑据此认出是哪个 Space 的哪个成员。
 * 同一个对象也记着每个会话最近一次 `tasks.submit` 带来的 `spaceContext`，给服务器上的上下文源读。
 */
export class HostDesk {
  readonly #pending = new Map<string, Pending>();
  readonly #contexts = new Map<string, { system: string; notices?: string }>();
  constructor(private readonly options: HostDeskOptions) {}

  /** 现在有没有电脑在线（发起调用前先问，免得白做文件快照）。 */
  online(): boolean { return this.options.online(); }

  /** 发起调用，等电脑回答。失败一律是 `DeskCallError`。 */
  call(input: { readonly sessionId: string; readonly method: DeskCallMethod; readonly params: Readonly<Record<string, unknown>>; readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<unknown> {
    if (input.signal?.aborted) return Promise.reject(new DeskCallError("ABORTED", "调用已取消，没有执行。"));
    if (!this.options.online()) return Promise.reject(new DeskCallError("OFFLINE", "电脑不在线，没有执行。"));
    const timeoutMs = Math.min(Math.max(input.timeoutMs ?? DESK_CALL_TIMEOUT_MS, 1), DESK_CALL_MAX_TIMEOUT_MS);
    const now = this.options.now?.() ?? Date.now();
    const call: DeskCall = { callId: randomUUID(), sessionId: input.sessionId, method: input.method, params: input.params, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + timeoutMs).toISOString() };
    return new Promise((resolve, reject) => {
      const settle = (outcome: { readonly result: unknown } | { readonly error: DeskCallError }) => {
        if (!this.#pending.delete(call.callId)) return;
        clearTimeout(timer); input.signal?.removeEventListener("abort", abort);
        if ("error" in outcome) reject(outcome.error); else resolve(outcome.result);
      };
      const abort = () => settle({ error: new DeskCallError("ABORTED", "调用已取消，没有执行。") });
      const timer = setTimeout(() => settle({ error: new DeskCallError("TIMEOUT", "电脑没有回应，没有执行。") }), timeoutMs);
      this.#pending.set(call.callId, { call, settle });
      input.signal?.addEventListener("abort", abort, { once: true });
      try { this.options.publish([call]); } catch { /* 推送只是通知；电脑连上后还能用 desk.pending 拉 */ }
    });
  }

  /** 电脑回答。没有这个调用（已超时、已回答、编号不对）是 `CONFLICT`。 */
  reply(params: DeskReplyParams): void {
    const pending = this.#pending.get(params.callId);
    if (!pending) throw new HostError("CONFLICT", "Desk call already settled or unknown");
    pending.settle("error" in params ? { error: new DeskCallError(params.error.code, params.error.message) } : { result: params.result });
  }

  /** 还没回答的调用。 */
  pending(): DeskPendingResult { return { calls: [...this.#pending.values()].map(item => item.call) }; }

  /** 记下这个会话这一轮的上下文。系统段每轮整段换；通知只在带了新的时才换（没变就不重复给）。 */
  setTurnContext(sessionId: string, context: SpaceTurnContext): void {
    const previous = this.#contexts.get(sessionId);
    this.#contexts.delete(sessionId);
    const notices = context.notices ?? previous?.notices;
    this.#contexts.set(sessionId, { system: context.system, ...(notices === undefined ? {} : { notices }) });
    if (this.#contexts.size > TURN_CONTEXT_LIMIT) this.#contexts.delete(this.#contexts.keys().next().value as string);
  }
  turnContext(sessionId: string): SpaceTurnContext | undefined { return this.#contexts.get(sessionId); }

  /** 停机时把挂着的调用都了结。 */
  dispose(): void {
    for (const pending of [...this.#pending.values()]) pending.settle({ error: new DeskCallError("ABORTED", "服务器正在停止，没有执行。") });
  }
}

/**
 * 给服务器上的 Space 插件（`@actspace/tool-space-remote`）的 Host 端口：反向通道、会话工作区文件的快照、每轮的 Space 上下文。
 * 端口的形状由插件那边定（`SpaceRemoteHostPort`），这里只按结构给出，Host 不依赖插件包；登记用的 id 是插件包导出的 `SPACE_REMOTE_HOST_PORT_ID`。
 */
export function createSpaceRemoteHostPort(input: { readonly desk: HostDesk; readonly artifacts: import("./artifacts.js").HostArtifacts }) {
  return Object.freeze({
    online: () => input.desk.online(),
    call: (call: Parameters<HostDesk["call"]>[0]) => input.desk.call(call),
    snapshot: (request: { readonly sessionId: string; readonly workspaceRoot: string; readonly path: string }) => input.artifacts.reference(request.sessionId, request.workspaceRoot, request.path),
    turnContext: (sessionId: string) => input.desk.turnContext(sessionId),
  });
}
