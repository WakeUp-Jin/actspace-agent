import { TaskPositions } from "./task-positions.js";
import type { TaskSnapshot } from "@actspace/shared/runtime-v2";
import { isRecord, parseDeskOperation, parseSpaceTurnContext } from "@actspace/shared/host-protocol";
import type { HostObservations } from "./observation.js";
import { randomUUID } from "node:crypto";
import {
  DESK_CALL_TIMEOUT_MS,
  HostError,
  type DeskCall,
  type DeskCallMethod,
  type DeskPendingResult,
  type DeskReplyParams,
  type SpaceTurnContext,
} from "@actspace/shared/host-protocol";

/** 电脑调用没有拿到结果：`code` 是 `OFFLINE`（没有电脑订阅）、`TIMEOUT`、`ABORTED`，或电脑自己回的错误码。 */
export class DeskCallError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "DeskCallError";
  }
}
/** 一次电脑调用最长等多久：`send_file` 按文件大小放宽，也不超过这个数。 */
export const DESK_CALL_MAX_TIMEOUT_MS = 10 * 60_000;
type Route = { taskId: string; deviceId: string; spaceId: string; context: SpaceTurnContext };
type Pending = {
  deviceId: string;
  readonly call: DeskCall;
  readonly settle: (outcome: { readonly result: unknown } | { readonly error: DeskCallError }) => void;
};
export type HostDeskOptions = {
  online(deviceId: string): boolean;
  publish(calls: readonly DeskCall[], deviceId: string): void;
  now?(): number;
};

/** Rebuildable index of active return routes. Queued content never authorizes a call. */
export class HostDesk {
  readonly #positions = new TaskPositions();
  readonly #pending = new Map<string, Pending>();
  readonly #active = new Map<string, Route>();
  #hub?: HostObservations;
  #off?: () => void;
  constructor(private readonly options: HostDeskOptions) {}
  bind(observations: HostObservations) {
    this.#off?.();
    this.#hub = observations;
    this.#off = observations.onOffline((deviceId) => this.disconnect(deviceId));
  }

  /** Only at task transitions. The tool and context hot paths use one map lookup. */
  track(snapshot: TaskSnapshot) {
    const { sessionId, runs } = snapshot;
    const run = runs.at(-1);
    let task = run?.state === "running" ? this.#positions.byTask(snapshot, run.taskId) : undefined;
    // Recovery has at most three continuations. Preserve the original task identity.
    for (let i = 0; task?.continuationOf && i < 3; i++) {
      const id = task.continuationOf;
      task = this.#positions.byTask(snapshot, id);
    }
    const saved = isRecord(task?.content) ? task.content.spaceReturn : undefined;
    let route: Route | undefined;
    if (task && isRecord(saved) && typeof saved.deviceId === "string" && typeof saved.spaceId === "string") {
      route = {
        taskId: task.taskId,
        deviceId: saved.deviceId,
        spaceId: saved.spaceId,
        context: parseSpaceTurnContext(saved.context),
      };
    }
    const previous = this.#active.get(sessionId);
    if (previous && previous.taskId !== route?.taskId) {
      for (const item of this.#pending.values())
        if (item.call.sessionId === sessionId) item.settle({ error: new DeskCallError("ABORTED", "任务已结束。") });
    }
    if (route) this.#active.set(sessionId, route);
    else this.#active.delete(sessionId);
  }
  turnContext(sessionId: string) {
    return this.#active.get(sessionId)?.context;
  }
  route(sessionId: string) {
    const route = this.#active.get(sessionId);
    if (route) return { taskId: route.taskId, spaceId: route.spaceId };
  }
  online(sessionId: string): boolean {
    const route = this.#active.get(sessionId);
    return !!route && (this.#hub?.hasSubscribers("host", route.deviceId) ?? this.options.online(route.deviceId));
  }
  disconnect(deviceId: string) {
    for (const item of this.#pending.values())
      if (item.deviceId === deviceId) item.settle({ error: new DeskCallError("OFFLINE", "电脑已断开。") });
  }

  /** 发起调用，等电脑回答。失败一律是 `DeskCallError`。 */
  call(input: {
    readonly taskId: string;
    readonly sessionId: string;
    readonly method: DeskCallMethod;
    readonly params: Readonly<Record<string, unknown>>;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  }): Promise<unknown> {
    if (input.signal?.aborted) return Promise.reject(new DeskCallError("ABORTED", "调用已取消，没有执行。"));
    const route = this.#active.get(input.sessionId);
    if (!route || route.taskId !== input.taskId)
      return Promise.reject(new DeskCallError("NOT_MEMBER", "任务没有可用的 Space 回程。"));
    if (!(this.#hub?.hasSubscribers("host", route.deviceId) ?? this.options.online(route.deviceId)))
      return Promise.reject(new DeskCallError("OFFLINE", "电脑不在线，没有执行。"));
    const timeoutMs = Math.min(Math.max(input.timeoutMs ?? DESK_CALL_TIMEOUT_MS, 1), DESK_CALL_MAX_TIMEOUT_MS);
    const now = this.options.now?.() ?? Date.now();
    const call: DeskCall = {
      callId: randomUUID(),
      taskId: route.taskId,
      sessionId: input.sessionId,
      ...parseDeskOperation(input.method, input.params),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + timeoutMs).toISOString(),
    };
    return new Promise((resolve, reject) => {
      const settle = (outcome: { readonly result: unknown } | { readonly error: DeskCallError }) => {
        if (!this.#pending.delete(call.callId)) return;
        clearTimeout(timer);
        input.signal?.removeEventListener("abort", abort);
        if ("error" in outcome) reject(outcome.error);
        else resolve(outcome.result);
      };
      const abort = () => settle({ error: new DeskCallError("ABORTED", "调用已取消，没有执行。") });
      const timer = setTimeout(
        () => settle({ error: new DeskCallError("TIMEOUT", "电脑没有回应，没有执行。") }),
        timeoutMs,
      );
      this.#pending.set(call.callId, { call, settle, deviceId: route.deviceId });
      input.signal?.addEventListener("abort", abort, { once: true });
      try {
        if (this.#hub) this.#hub.publishDevice(route.deviceId, { kind: "desk-calls", calls: [call] });
        else this.options.publish([call], route.deviceId);
      } catch {
        /* 推送只是通知；电脑连上后还能用 desk.pending 拉 */
      }
    });
  }

  /** 电脑回答。没有这个调用（已超时、已回答、编号不对）是 `CONFLICT`。 */
  lookup(callId: string, deviceId: string) {
    const item = this.#pending.get(callId);
    if (!item) throw new HostError("CONFLICT", "Desk call already settled or unknown");
    if (item.deviceId !== deviceId) throw new HostError("FORBIDDEN", "Desk call belongs to another device");
    return item.call;
  }
  reply(params: DeskReplyParams, deviceId: string): void {
    const pending = this.#pending.get(params.callId);
    if (!pending) throw new HostError("CONFLICT", "Desk call already settled or unknown");
    if (pending.deviceId !== deviceId) throw new HostError("FORBIDDEN", "Desk call belongs to another device");
    pending.settle(
      "error" in params
        ? { error: new DeskCallError(params.error.code, params.error.message) }
        : { result: params.result },
    );
  }

  /** 还没回答的调用。 */
  pending(deviceId: string): DeskPendingResult {
    return { calls: [...this.#pending.values()].filter((item) => item.deviceId === deviceId).map((item) => item.call) };
  }

  /** 停机时把挂着的调用都了结。 */
  dispose(): void {
    this.#off?.();
    this.#active.clear();
    for (const pending of [...this.#pending.values()])
      pending.settle({ error: new DeskCallError("ABORTED", "服务器正在停止，没有执行。") });
  }
}

/**
 * 给服务器上的 Space 插件（`@actspace/tool-space-remote`）的 Host 端口：反向通道、会话工作区文件的快照、每轮的 Space 上下文。
 * 端口的形状由插件那边定（`SpaceRemoteHostPort`），这里只按结构给出，Host 不依赖插件包；登记用的 id 是插件包导出的 `SPACE_REMOTE_HOST_PORT_ID`。
 */
export function createSpaceRemoteHostPort(input: {
  readonly desk: HostDesk;
  readonly artifacts: import("./artifacts.js").HostArtifacts;
}) {
  return Object.freeze({
    online: (sessionId: string) => input.desk.online(sessionId),
    route: (sessionId: string) => input.desk.route(sessionId),
    call: (call: Parameters<HostDesk["call"]>[0]) => input.desk.call(call),
    snapshot: (request: { readonly sessionId: string; readonly workspaceRoot: string; readonly path: string }) =>
      input.artifacts.reference(request.sessionId, request.workspaceRoot, request.path),
    turnContext: (sessionId: string) => input.desk.turnContext(sessionId),
  });
}
