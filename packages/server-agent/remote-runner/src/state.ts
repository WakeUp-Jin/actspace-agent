import type { REMOTE_SUBMISSION_EVENT, REMOTE_SUBMISSION_OWNER, RemoteSubmission } from "@actspace/session-journal";
import type { RuntimeJsonValue, SessionEventEnvelopeV1 } from "@actspace/shared/runtime-v2";
import { contentText } from "./format.js";
import type { RemoteSession } from "./types.js";

/** 本机成员会话对应的服务器会话：每一步的 `request/header` 带一份，续接时取最新的一条。 */
export type RemoteSessionRef = { readonly hostId: string; readonly sessionId: string };

export const submissionOwner = "actspace.agent-service" satisfies typeof REMOTE_SUBMISSION_OWNER;
export const submissionEvent = `plugin/${submissionOwner}/remote-submission` satisfies typeof REMOTE_SUBMISSION_EVENT;

// The Host codec validates the required payload, owner and version before a journal projection sees it.
function isSubmission(event: SessionEventEnvelopeV1): event is SessionEventEnvelopeV1 & { data: RemoteSubmission } {
  return event.type === submissionEvent && event.source.ownerPluginId === submissionOwner && event.eventVersion === 1;
}

const REMOTE_SESSION = Symbol.for("actspace.remote-session");
const MIRRORED = Symbol.for("actspace.remote-mirrored");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 服务器会话的固定编号：同一条成员会话永远对应同一个，建会话重发也不会多出一条。 */
export function remoteSessionIdFor(localSessionId: string): string {
  return `spm-${localSessionId}`;
}
/** 服务器上这类会话（成员会话）的编号特征，桌面端的列表和审批托盘靠它认出并滤掉。 */
export function isMemberRemoteSessionId(sessionId: string): boolean {
  return sessionId.startsWith("spm-");
}

export function remoteSessionOf(session: RemoteSession): RemoteSessionRef | undefined {
  return session.journal.project<RemoteSessionRef | undefined>(REMOTE_SESSION, () => undefined, (previous, event) => {
    if (isSubmission(event)) return { hostId: event.data.hostId, sessionId: event.data.sessionId };
    if (event.type !== "request/header" || !isRecord(event.data) || !isRecord(event.data.remote)) return previous;
    const { hostId, sessionId } = event.data.remote;
    return typeof hostId === "string" && typeof sessionId === "string" ? { hostId, sessionId } : previous;
  });
}

/** 已经写进本机日志的服务器那一侧的编号：断线补写、重复到达时按它去重。 */
export type MirroredIds = {
  readonly steps: Set<string>;
  readonly messages: Set<string>;
  readonly calls: Set<string>;
  readonly results: Set<string>;
  readonly headers: Set<string>;
  readonly asked: Set<string>;
  readonly decided: Set<string>;
  readonly finishedSteps: Set<string>;
};

/**
 * 增量投影：只在日志追加时往集合里加，不扫描历史日志。集合原地更新（同一个对象返回），
 * 工作量只跟新写的事件有关。
 */
export function mirroredIdsOf(session: RemoteSession): MirroredIds {
  return session.journal.project<MirroredIds>(MIRRORED, () => ({ steps: new Set(), messages: new Set(), calls: new Set(), results: new Set(), headers: new Set(), asked: new Set(), decided: new Set(), finishedSteps: new Set() }), (ids, event) => {
    const data = isRecord(event.data) ? event.data : undefined;
    if (data === undefined) return ids;
    const text = (key: string) => (typeof data[key] === "string" ? (data[key] as string) : undefined);
    switch (event.type) {
      case "step/start": { const id = text("stepId"); if (id) ids.steps.add(id); break; }
      case "step/end": { const id = text("stepId"); if (id) ids.finishedSteps.add(id); break; }
      case "assistant/message": { const id = text("messageId"); if (id) ids.messages.add(id); break; }
      case "request/header": { const id = text("requestId"); if (id) ids.headers.add(id); break; }
      case "tool/call": { const id = text("callId"); if (id) ids.calls.add(id); break; }
      case "tool/result": { const id = text("callId"); if (id) ids.results.add(id); break; }
      case "permission/asked": { const id = text("requestId"); if (id) ids.asked.add(id); break; }
      case "permission/decided": { const id = text("requestId"); if (id) ids.decided.add(id); break; }
      default: break;
    }
    return ids;
  });
}

/** 上一轮是被重启（或退出）打断的远程轮：下次叫醒时接着观察它（设计第 11 节「电脑关了再开」）。 */
export type InterruptedRemoteTurn = {
  readonly submission?: RemoteSubmission;
  readonly inserts?: readonly RemoteSubmission[];
  readonly unsent?: string;
  /** 那一轮的编号：服务器上对应任务的 `submissionId` 就是它（插入的任务是 `<编号>:in:<n>`）。 */
  readonly agentRunId: string;
  /** 本机已经抄过的最后一步在服务器日志里的序号；还没抄过任何一步是 undefined。 */
  readonly lastStepSeq: number | undefined;
};

type LastTurn = {
  submission?: RemoteSubmission; turnId?: string; agentRunId: string; runId: string;
  interrupted: boolean; stopped: boolean; remote: boolean; lastStepSeq?: number;
  inputs: Map<string, RuntimeJsonValue>; inserts: Map<string, RemoteSubmission>;
};
export type StopTarget = {
  primary: RemoteSubmission;
  inserts: readonly RemoteSubmission[];
  taskId?: string;
  confirming?: Promise<boolean>;
};
type History = { last?: LastTurn; active?: string; observing: Map<string, LastTurn>; stops: Map<string, StopTarget> };
const LAST_TURN = Symbol.for("actspace.remote-last-turn");

function fresh(id: string): LastTurn {
  return { runId: id, agentRunId: id, interrupted: false, stopped: false, remote: false, inputs: new Map(), inserts: new Map() };
}

// Follow the scheduler as well as the mirror. A crash can precede even turn/start.
// Each durable intent consumes just the user/inbox inputs since the previous intent.
function history(session: RemoteSession): History {
  return session.journal.project<History>(LAST_TURN, () => ({ stops: new Map(), observing: new Map() }), (state, event) => {
    const d = event.data;
    if (!isRecord(d)) return state;
    const task = event.type === `plugin/${submissionOwner}/task`;
    const run = event.type === `plugin/${submissionOwner}/run`;
    const queue = event.type === `plugin/${submissionOwner}/queue`;
    if ((task || run || queue) && d.sessionId !== session.header.sessionId) return state;
    if (task && d.op === "restart" && d.observe && typeof d.taskId === "string" && state.last && state.last.runId === d.runId)
      state.observing.set(d.taskId, state.last);
    if (run && d.op === "start" && typeof d.runId === "string" && typeof d.taskId === "string") {
      state.last = state.observing.get(d.taskId) ?? fresh(d.runId);
      state.last.runId = d.runId;
      state.active = d.runId;
      state.observing.delete(d.taskId);
    }
    if (event.type === "turn/start" && typeof d.turnId === "string" && typeof d.agentRunId === "string") {
      if (!state.last || (state.last.runId !== d.agentRunId && !(state.last.interrupted && state.last.remote && !state.last.stopped)))
        state.last = fresh(d.agentRunId);
      state.last.runId = d.agentRunId;
      state.last.turnId = d.turnId;
      state.last.interrupted = false;
    }
    const t = state.last;
    if (!t) return state;
    if (task && typeof d.taskId === "string" && (d.op === "stop" || d.op === "cancel")) {
      const target = state.observing.get(d.taskId) ?? (d.op === "stop" && d.runId === t.runId ? t : undefined);
      if (!target) return state;
      state.observing.delete(d.taskId);
      target.stopped = true;
      if (target.submission) state.stops.set(target.agentRunId, { primary: target.submission, inserts: [...target.inserts.values()], taskId: d.taskId });
      return state;
    }
    if (state.active === t.runId && ((queue && d.op === "recover") || (run && d.op === "finish" && d.runId === t.runId))) {
      t.interrupted = queue || d.outcome === "interrupted";
      state.active = undefined;
    }
    if (((event.type === "user/message" && d.agentRunId === t.runId) ||
      (event.type === "agent/inbox/spliced" && d.operation === "claim")) && typeof d.messageId === "string" && d.content !== undefined)
      t.inputs.set(d.messageId, d.content);
    if (d.turnId !== t.turnId) return state;
    if (isSubmission(event)) {
      if (t.submission && event.data.submissionId !== t.agentRunId) t.inserts.set(event.data.submissionId, event.data);
      else {
        t.submission = event.data;
        t.agentRunId = event.data.submissionId;
      }
      t.remote = true;
      t.inputs.clear();
    }
    if (event.type === "request/header" && isRecord(d.remote)) t.remote = true;
    if (event.type === "step/start" && isRecord(d.metadata) && typeof d.metadata.remoteSeq === "number") t.lastStepSeq = d.metadata.remoteSeq;
    if (event.type === "turn/end") {
      t.interrupted = d.reason === "interrupted";
      if (d.reason === "aborted") state.stops.delete(t.agentRunId);
    }
    return state;
  });
}

export function stoppedSubmissions(session: RemoteSession): Map<string, StopTarget> {
  return history(session).stops;
}
export function hasRecordedInput(session: RemoteSession, runId: string, messageId: string): boolean {
  const t = history(session).last;
  return t?.runId === runId && t.inputs.has(messageId);
}
export function stoppedRemoteTurn(session: RemoteSession): boolean {
  return history(session).last?.stopped === true;
}
export function interruptedRemoteTurnOf(session: RemoteSession, serverMember = false): InterruptedRemoteTurn | undefined {
  const t = history(session).last;
  if (!t?.interrupted || t.stopped || !(t.remote || serverMember)) return;
  return { submission: t.submission, agentRunId: t.agentRunId, lastStepSeq: t.lastStepSeq,
    inserts: [...t.inserts.values()], unsent: [...t.inputs.values()].map(contentText).join("\n\n") };
}
