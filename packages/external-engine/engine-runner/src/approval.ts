import { createHash, randomUUID } from "node:crypto";
import { coreEvent, type ApprovalDecision, type ApprovalRequest, type CoreEventDataMap, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { EngineApprovalPort, EngineSession } from "./types.js";

const DEFAULT_TIMEOUT_MS = 3 * 60 * 60_000;
const REVIEW_TIMEOUT_MS = 30_000;
export const ENGINE_PLUGIN_ID = "external-engine";

export type ApprovalOutcome = {
  readonly allow: boolean;
  readonly mode: "auto" | "manual";
  readonly reason?: string;
};

type Ask = {
  readonly session: EngineSession;
  readonly port: EngineApprovalPort | undefined;
  readonly callId: string;
  readonly toolName: string;
  readonly summary: string;
  readonly args: RuntimeJsonValue;
  readonly agentRunId: string;
  readonly agentId?: string;
  readonly model?: string;
  readonly workspaceRoot: string;
  readonly mode: "default" | "auto-review";
  readonly signal: AbortSignal;
  /** 会话的权限模式是否还是发起这次审批时的那个。 */
  readonly modeChanged: () => boolean;
  readonly subscribePermissionMode?: (listener: () => void) => () => void;
  /** 成员审批有自己的等待逻辑：模式变了不撤销正在等的请求。 */
  readonly memberApproval?: boolean;
};

/** 写进日志的数据必须是纯 JSON，值是 undefined 的字段也会被拒。 */
function plain<T>(data: T): T {
  // perf-allow: one approval request or decision, not a per-request path.
  return JSON.parse(JSON.stringify(data)) as T;
}

/**
 * 引擎发来审批（规范第 11 节）：「替我审批」先交自动审批，批了就不打扰用户；
 * 其余写「等待审批」，走现有的审批通道，决定写回日志。只有同意这一次和拒绝。
 * 调用方保证这条调用的 `tool/call` 已经写进日志（自动审批要从日志里找它）。
 * 返回 `mode-changed`：权限模式在定下来之前变了，这次的请求已撤销，调用方按新模式再来一次（和 ActSpace 自己的工具一样）。
 */
export async function askApproval(ask: Ask): Promise<ApprovalOutcome | "mode-changed"> {
  if (ask.mode === "auto-review" && ask.port?.autoReview) {
    const controller = new AbortController();
    const abort = () => controller.abort(ask.signal.reason);
    ask.signal.addEventListener("abort", abort, { once: true });
    const unsubscribe = ask.subscribePermissionMode?.(() => { if (ask.modeChanged()) controller.abort("permission-mode-changed"); });
    const interrupted = new Promise<never>((_, reject) => { controller.signal.addEventListener("abort", () => reject(new Error("review interrupted")), { once: true }); });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const review = ask.port.autoReview({ callId: ask.callId, ...(ask.model ? { model: ask.model } : {}), workspaceRoot: ask.workspaceRoot, action: { name: ask.toolName, args: ask.args, resources: [], reasons: [{ code: "EXTERNAL_ENGINE_TOOL", message: ask.summary }] }, signal: controller.signal });
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("review timeout")), REVIEW_TIMEOUT_MS); });
      const result = await Promise.race([review, timeout, interrupted]);
      if (ask.signal.aborted) return { allow: false, mode: "manual", reason: "已停止" };
      if (ask.modeChanged()) return "mode-changed";
      if (result.approved === true) return { allow: true, mode: "auto", ...(result.reason ? { reason: String(result.reason).slice(0, 500) } : {}) };
    } catch {
      /* 自动审批不可用或超时：转人工 */
    } finally {
      unsubscribe?.();
      if (timer !== undefined) clearTimeout(timer);
      controller.abort("review-finished");
      ask.signal.removeEventListener("abort", abort);
    }
  }
  // 自动审批期间模式变了（包括它失败的情况）：不再按旧模式去问用户。
  if (!ask.signal.aborted && ask.modeChanged()) return "mode-changed";
  return askUser(ask);
}

async function askUser(ask: Ask): Promise<ApprovalOutcome | "mode-changed"> {
  const broker = ask.port?.broker;
  const requestId = randomUUID();
  const now = Date.now();
  const timeoutMs = ask.port?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const request: ApprovalRequest = {
    schemaVersion: 1,
    requestId,
    callId: ask.callId,
    sessionId: ask.session.header.sessionId,
    agentRunId: ask.agentRunId,
    agentId: ask.agentId ?? `main:${ask.session.header.sessionId}`,
    pluginId: ENGINE_PLUGIN_ID,
    toolName: ask.toolName,
    definitionDigest: "external-engine-v1",
    normalizedArgsDigest: createHash("sha256").update(JSON.stringify(ask.args)).digest("hex"),
    reasons: [{ code: "EXTERNAL_ENGINE_TOOL", message: ask.summary, risk: "medium" }],
    resources: [],
    grantSuggestions: [],
    supportedLifetimes: ["once"],
    requestedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + timeoutMs).toISOString(),
  };
  const append = async <T extends "permission/asked" | "permission/decided">(type: T, data: CoreEventDataMap[T]) => {
    await ask.session.append(coreEvent(type, plain(data)));
    await ask.session.flush();
  };
  const deny = (code: Extract<ApprovalDecision, { kind: "deny" }>["code"]): ApprovalDecision => ({ requestId, kind: "deny", code, decidedAt: new Date().toISOString() });
  await append("permission/asked", request);
  if (ask.signal.aborted) {
    await append("permission/decided", deny("aborted"));
    return { allow: false, mode: "manual", reason: "已停止" };
  }
  let decision: ApprovalDecision;
  let superseded = false;
  if (!broker) decision = deny("broker-unavailable");
  else {
    const cancel = new AbortController();
    const signal = AbortSignal.any([ask.signal, cancel.signal, AbortSignal.timeout(Math.max(1, timeoutMs))]);
    let settled = false;
    const changed = () => {
      if (ask.memberApproval || !ask.modeChanged()) return;
      // 同时到达的用户决定优先于撤销。
      queueMicrotask(() => { if (!settled && !ask.signal.aborted && ask.modeChanged()) cancel.abort("permission-mode-changed"); });
    };
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = ask.subscribePermissionMode?.(changed);
      const response = broker(request, signal).then((answer) => { settled = true; return answer; });
      changed(); // 写请求记录和订阅的这段时间里模式也可能已经变了。
      decision = await response;
    } catch {
      decision = deny(ask.signal.aborted || cancel.signal.aborted ? "aborted" : signal.aborted ? "timeout" : "broker-unavailable");
    } finally {
      unsubscribe?.();
    }
    // 撤销前通道已经收下的同意或拒绝照常算数。
    superseded = cancel.signal.aborted && !ask.signal.aborted && decision.kind === "deny" && decision.code === "aborted";
    if (superseded) decision = { requestId, kind: "deny", code: "aborted", decidedAt: new Date().toISOString(), reason: "permission-mode-changed" };
  }
  const valid = decision.requestId === requestId && Number.isFinite(Date.parse(decision.decidedAt)) && (decision.kind === "deny" || (decision.kind === "once" && Date.now() < now + timeoutMs));
  if (!valid) decision = deny("invalid-decision");
  if (ask.signal.aborted && decision.kind !== "deny") decision = deny("aborted");
  await append("permission/decided", decision);
  if (superseded) return "mode-changed";
  return { allow: decision.kind === "once", mode: "manual", ...(decision.kind === "deny" && decision.reason ? { reason: decision.reason } : {}) };
}
