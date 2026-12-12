import type { REMOTE_SUBMISSION_EVENT, REMOTE_SUBMISSION_OWNER, RemoteSubmission } from "@actspace/session-journal";
import type { SessionEventEnvelopeV1 } from "@actspace/shared/runtime-v2";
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
  /** 那一轮的编号：服务器上对应任务的 `submissionId` 就是它（插入的任务是 `<编号>:in:<n>`）。 */
  readonly agentRunId: string;
  /** 本机已经抄过的最后一步在服务器日志里的序号；还没抄过任何一步是 undefined。 */
  readonly lastStepSeq: number | undefined;
};

type LastTurn = { submission?: RemoteSubmission; turnId: string; agentRunId: string; reason: string | undefined; remote: boolean; lastStepSeq: number | undefined };
const LAST_TURN = Symbol.for("actspace.remote-last-turn");

export function interruptedRemoteTurnOf(session: RemoteSession): InterruptedRemoteTurn | undefined {
  const last = session.journal.project<LastTurn | undefined>(LAST_TURN, () => undefined, (turn, event) => {
    const data = isRecord(event.data) ? event.data : undefined;
    if (data === undefined) return turn;
    if (event.type === "turn/start" && typeof data.turnId === "string" && typeof data.agentRunId === "string") {
      // Another crash can split the new turn header and the repeated intent.
      if (turn?.reason === "interrupted" && turn.submission) return { ...turn, turnId: data.turnId, reason: undefined };
      return { turnId: data.turnId, agentRunId: data.agentRunId, reason: undefined, remote: false, lastStepSeq: undefined };
    }
    if (turn === undefined || data.turnId !== turn.turnId) return turn;
    if (isSubmission(event)) {
      turn.submission = event.data;
      turn.agentRunId = event.data.submissionId;
      turn.remote = true;
      return turn;
    }
    if (event.type === "request/header" && isRecord(data.remote)) turn.remote = true;
    else if (event.type === "step/start" && isRecord(data.metadata) && typeof data.metadata.remoteSeq === "number") turn.lastStepSeq = data.metadata.remoteSeq;
    else if (event.type === "turn/end" && typeof data.reason === "string") turn.reason = data.reason;
    return turn;
  });
  return last?.reason === "interrupted" && last.remote ? { submission: last.submission, agentRunId: last.agentRunId, lastStepSeq: last.lastStepSeq } : undefined;
}
