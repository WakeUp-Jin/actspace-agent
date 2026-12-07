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
 */
export async function askApproval(ask: Ask): Promise<ApprovalOutcome> {
  if (ask.mode === "auto-review" && ask.port?.autoReview) {
    const controller = new AbortController();
    const abort = () => controller.abort(ask.signal.reason);
    ask.signal.addEventListener("abort", abort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const review = ask.port.autoReview({ callId: ask.callId, ...(ask.model ? { model: ask.model } : {}), workspaceRoot: ask.workspaceRoot, action: { name: ask.toolName, args: ask.args, resources: [], reasons: [{ code: "EXTERNAL_ENGINE_TOOL", message: ask.summary }] }, signal: controller.signal });
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("review timeout")), REVIEW_TIMEOUT_MS); });
      const result = await Promise.race([review, timeout]);
      if (ask.signal.aborted) return { allow: false, mode: "manual", reason: "已停止" };
      if (result.approved === true) return { allow: true, mode: "auto", ...(result.reason ? { reason: String(result.reason).slice(0, 500) } : {}) };
    } catch {
      /* 自动审批不可用或超时：转人工 */
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      controller.abort("review-finished");
      ask.signal.removeEventListener("abort", abort);
    }
  }
  return askUser(ask);
}

async function askUser(ask: Ask): Promise<ApprovalOutcome> {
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
  if (!broker) decision = deny("broker-unavailable");
  else {
    const signal = AbortSignal.any([ask.signal, AbortSignal.timeout(Math.max(1, timeoutMs))]);
    try {
      decision = await broker(request, signal);
    } catch {
      decision = deny(ask.signal.aborted ? "aborted" : signal.aborted ? "timeout" : "broker-unavailable");
    }
  }
  const valid = decision.requestId === requestId && Number.isFinite(Date.parse(decision.decidedAt)) && (decision.kind === "deny" || (decision.kind === "once" && Date.now() < now + timeoutMs));
  if (!valid) decision = deny("invalid-decision");
  if (ask.signal.aborted && decision.kind !== "deny") decision = deny("aborted");
  await append("permission/decided", decision);
  return { allow: decision.kind === "once", mode: "manual", ...(decision.kind === "deny" && decision.reason ? { reason: decision.reason } : {}) };
}
