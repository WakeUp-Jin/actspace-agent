import { normalizeModelKey, type UsageActivityRow, type UsageActivityStatus, usageActivityCost, usageActivityTokens } from "@actspace/shared";
import type { RuntimeJsonValue, RuntimeSessionSnapshot, SessionEventEnvelopeV1 } from "@actspace/shared/runtime-v2";

// 从 @actspace/client 的 sessions/chat.ts 搬来：统计读取服务是插件，副本不能导入不在共享模块名单里的 @actspace/client，
// 而且下面的缓存是模块级状态，只能留在唯一使用它的包里。

type EventRecord = Readonly<Record<string, RuntimeJsonValue>>;

type UsageSession = Pick<RuntimeSessionSnapshot, "sessionId" | "throughJournalSeq" | "workspaceRoot" | "metadata">;

type ActivityRequestState = {
  requestId: string;
  agentRunId: string;
  turnId: string;
  stepId: string;
  providerId?: string;
  model?: string;
  modelKey?: UsageActivityRow["modelKey"];
  attempt?: number;
  header: SessionEventEnvelopeV1;
  context?: SessionEventEnvelopeV1;
  assistant?: SessionEventEnvelopeV1;
  stepEnd?: SessionEventEnvelopeV1;
  retry?: SessionEventEnvelopeV1;
  retryStarted?: SessionEventEnvelopeV1;
  retryOfRequestId?: string;
};

const activityRowsCache = new WeakMap<readonly SessionEventEnvelopeV1[], { revision: number; sessionId: string; rows: UsageActivityRow[] }>();

export function projectSessionUsageActivities(snapshot: UsageSession, journal: readonly SessionEventEnvelopeV1[]): UsageActivityRow[] {
  const cached = activityRowsCache.get(journal);
  if (cached?.revision === snapshot.throughJournalSeq && cached.sessionId === snapshot.sessionId) return cached.rows;
  const runByTurn = new Map<string, string>();
  for (const event of journal) {
    const data = record(event.data);
    const turnId = string(data.turnId);
    const runId = string(data.agentRunId);
    if (turnId && runId) runByTurn.set(turnId, runId);
  }

  const requests = new Map<string, ActivityRequestState>();
  const requestsByStep = new Map<string, ActivityRequestState[]>();
  const retries = new Map<string, SessionEventEnvelopeV1>();
  const retryStarted = new Map<string, SessionEventEnvelopeV1>();
  const auxiliary = new Map<string, { start: SessionEventEnvelopeV1; end?: SessionEventEnvelopeV1 }>();

  for (const event of journal) {
    const data = record(event.data);
    if (event.type === "llm/auxiliary-start") {
      const attemptId = string(data.attemptId);
      if (attemptId) auxiliary.set(attemptId, { start: event });
      continue;
    }
    if (event.type === "llm/auxiliary-end") {
      const attemptId = string(data.attemptId);
      const attempt = attemptId ? auxiliary.get(attemptId) : undefined;
      if (attempt) attempt.end = event;
      continue;
    }
    if (event.type === "request/header") {
      const requestId = string(data.requestId);
      const turnId = string(data.turnId);
      const stepId = string(data.stepId);
      if (!requestId || !turnId || !stepId) continue;
      const state: ActivityRequestState = {
        requestId,
        agentRunId: runByTurn.get(turnId) ?? "system",
        turnId,
        stepId,
        providerId: string(data.routeId) ?? undefined,
        model: string(data.model) ?? undefined,
        attempt: finiteInteger(data.attempt) ?? undefined,
        header: event,
      };
      requests.set(requestId, state);
      const stepRequests = requestsByStep.get(stepId) ?? [];
      stepRequests.push(state);
      requestsByStep.set(stepId, stepRequests);
      continue;
    }
    if (event.type === "request/context") {
      const requestId = string(data.requestId);
      const state = requestId ? requests.get(requestId) : undefined;
      if (!state) continue;
      state.context = event;
      const contextSnapshot = record(data.snapshot);
      const prepared = record(contextSnapshot.prepared);
      state.providerId = string(prepared.route) ?? state.providerId;
      state.model = string(prepared.model) ?? state.model;
      state.modelKey = modelKeyFor(state.providerId, state.model);
      continue;
    }
    if (event.type === "assistant/message") {
      const requestId = string(data.requestId);
      const state = requestId ? requests.get(requestId) : undefined;
      if (state) state.assistant = event;
      continue;
    }
    if (event.type === "llm/retry") {
      const requestId = string(data.requestId);
      if (requestId) retries.set(requestId, event);
      continue;
    }
    if (event.type === "llm/retry-started") {
      const requestId = string(data.requestId);
      if (requestId) retryStarted.set(requestId, event);
      continue;
    }
    if (event.type === "step/end") {
      const stepId = string(data.stepId);
      if (!stepId) continue;
      const candidates = requestsByStep.get(stepId) ?? [];
      const candidate = [...candidates].reverse()[0];
      if (candidate && candidate.stepEnd === undefined) candidate.stepEnd = event;
      continue;
    }
  }

  for (const state of requests.values()) {
    state.retry = retries.get(state.requestId);
    state.retryStarted = retryStarted.get(state.requestId);
  }
  for (const state of requests.values()) {
    if (!state.retry) continue;
    const nextAttempt = finiteInteger(record(state.retry.data).nextAttempt);
    const successor = (requestsByStep.get(state.stepId) ?? []).find((candidate) => candidate.header.seq > state.retry!.seq && candidate.attempt === nextAttempt);
    if (successor) successor.retryOfRequestId = state.requestId;
  }

  const rows: UsageActivityRow[] = [];
  for (const state of requests.values()) rows.push(activityRowForRequest(snapshot, state));
  const previousAttempts = new Map<string, string>();
  for (const { start, end } of auxiliary.values()) {
    const row = activityRowForAuxiliary(snapshot, start, end);
    const previous = previousAttempts.get(row.logicalRequestId!);
    if (previous) row.retryOfRequestId = previous;
    previousAttempts.set(row.logicalRequestId!, row.requestId!);
    rows.push(row);
  }
  for (const row of rows) row.sessionTitle = snapshot.metadata.title ?? undefined;
  activityRowsCache.set(journal, { revision: snapshot.throughJournalSeq, sessionId: snapshot.sessionId, rows });
  return rows;
}

function activityRowForAuxiliary(snapshot: UsageSession, start: SessionEventEnvelopeV1, end: SessionEventEnvelopeV1 | undefined): UsageActivityRow {
  const data = record(start.data);
  const terminal = record(end?.data);
  const usage = record(terminal.usage);
  const cost = usageActivityCost(usage);
  const pricing = cost.costProvenance?.pricingSnapshot;
  const providerId = pricing?.providerId ?? string(data.routeId) ?? undefined;
  const model = pricing?.apiModel ?? string(data.model) ?? undefined;
  const startedAt = string(data.startedAt) ?? start.time;
  const endedAt = end ? string(terminal.finishedAt) ?? end.time : undefined;
  return {
    activityId: `${snapshot.sessionId}:auxiliary:${data.attemptId}`,
    kind: "llm_request", sessionId: snapshot.sessionId,
    agentRunId: string(data.agentRunId) ?? "system",
    turnId: string(data.turnId) ?? undefined, stepId: string(data.stepId) ?? undefined,
    requestId: string(data.attemptId) ?? undefined, callId: string(data.callId) ?? undefined,
    logicalRequestId: string(data.logicalRequestId) ?? undefined, purpose: data.purpose as UsageActivityRow["purpose"],
    routeId: string(data.routeId) ?? undefined, providerId, model,
    modelKey: modelKeyFor(providerId, model),
    ...(pricing?.connectionId ? { connectionId: pricing.connectionId } : {}),
    ...(snapshot.workspaceRoot ? { workspaceRoot: snapshot.workspaceRoot } : {}),
    startedAt, ...(endedAt ? { endedAt, durationMs: duration(startedAt, endedAt) } : {}),
    attempt: finiteInteger(data.attempt) ?? undefined,
    tokens: usageActivityTokens(usage), ...cost,
    status: end ? requestActivityStatus(string(terminal.status)) : "running",
    sourceEventSeq: start.seq, relatedEventSeqs: [start.seq, ...(end ? [end.seq] : [])],
  };
}

function activityRowForRequest(snapshot: UsageSession, state: ActivityRequestState): UsageActivityRow {
  const terminal = state.assistant && Object.keys(record(record(state.assistant.data).usage)).length ? state.assistant : state.stepEnd ?? state.assistant;
  const terminalData = terminal ? record(terminal.data) : {};
  const usage = record(terminalData.usage ?? record(state.retry?.data).usage);
  const retryData = state.retry ? record(state.retry.data) : {};
  const reason = string(terminalData.finishReason) ?? string(terminalData.reason);
  const status = terminal ? requestActivityStatus(reason) : state.retry ? "error" : "running";
  const cost = usageActivityCost(usage);
  const relatedEventSeqs = [state.header.seq, state.context?.seq, state.retry?.seq, state.retryStarted?.seq, state.assistant?.seq, state.stepEnd?.seq].filter((seq): seq is number => typeof seq === "number");
  const endedAt = terminal?.time ?? state.retry?.time;
  // 首字时间只在新日志里有；老会话缺失时两段都不记（页面算「没有首字记录」）。
  const firstTokenAt = string(record(state.assistant?.data).firstTokenAt);
  const ttftMs = firstTokenAt ? nonNegativeSpan(state.header.time, firstTokenAt) : undefined;
  const decodeMs = firstTokenAt && endedAt && ttftMs !== undefined ? nonNegativeSpan(firstTokenAt, endedAt) : undefined;
  return {
    activityId: `${snapshot.sessionId}:request:${state.requestId}`,
    kind: "llm_request",
    sessionId: snapshot.sessionId,
    agentRunId: state.agentRunId,
    turnId: state.turnId,
    stepId: state.stepId,
    requestId: state.requestId,
    ...(state.retry?.data && string(retryData.retryId) ? { retryId: string(retryData.retryId)! } : {}),
    ...(state.retryOfRequestId ? { retryOfRequestId: state.retryOfRequestId } : {}),
    ...(state.providerId ? { providerId: state.providerId } : {}),
    ...(state.modelKey ? { modelKey: state.modelKey } : {}),
    ...(state.model ? { model: state.model } : {}),
    ...(snapshot.workspaceRoot ? { workspaceRoot: snapshot.workspaceRoot } : {}),
    startedAt: state.header.time,
    ...(endedAt ? { endedAt } : {}),
    ...(endedAt ? { durationMs: duration(state.header.time, endedAt) } : {}),
    ...(ttftMs === undefined ? {} : { ttftMs }),
    ...(decodeMs === undefined ? {} : { decodeMs }),
    ...(state.attempt === undefined ? {} : { attempt: state.attempt }),
    tokens: usageActivityTokens(usage),
    ...cost,
    ...(cost.costProvenance?.pricingSnapshot ? { providerId: cost.costProvenance.pricingSnapshot.providerId, model: cost.costProvenance.pricingSnapshot.apiModel, ...(cost.costProvenance.pricingSnapshot.connectionId ? { connectionId: cost.costProvenance.pricingSnapshot.connectionId } : {}) } : {}),
    status,
    sourceEventSeq: state.header.seq,
    relatedEventSeqs: [...new Set(relatedEventSeqs)].sort((left, right) => left - right),
  };
}

function nonNegativeSpan(from: string, to: string): number | undefined {
  const ms = Date.parse(to) - Date.parse(from);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

function modelKeyFor(provider: string | undefined, model: string | undefined): UsageActivityRow["modelKey"] {
  if (!provider || !model) return undefined;
  return normalizeModelKey(`${provider}:${model}`);
}

function requestActivityStatus(reason: string | null): UsageActivityStatus {
  if (reason === "aborted") return "aborted";
  if (reason === "failed" || reason === "error") return "error";
  if (reason === "completed" || reason === "stop" || reason === "tool-use" || reason === "tool-calls" || reason === "success") return "success";
  return "unknown";
}

function record(value: RuntimeJsonValue | undefined): EventRecord { return isRecord(value) ? value : {}; }
function isRecord(value: RuntimeJsonValue | undefined): value is EventRecord { return value !== undefined && value !== null && typeof value === "object" && !Array.isArray(value); }
function string(value: RuntimeJsonValue | undefined): string | null { return typeof value === "string" && value.length > 0 ? value : null; }
function finiteInteger(value: RuntimeJsonValue | undefined): number | null { return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null; }
function duration(start: string, end?: string): number { if (!end) return 0; const value = Date.parse(end) - Date.parse(start); return Number.isFinite(value) && value > 0 ? value : 0; }
