import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import type { SessionHandle } from "@actspace/session-persistence";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { QUEUE_EVENT, RUN_EVENT, TASK_EVENT, validateSchedulingEvent, type TaskEvent } from "./task-events.js";

type Restart = Extract<TaskEvent, { op: "restart" }>;
type State = {
  paused: boolean;
  recovering: boolean;
  stopped?: string;
  active?: string;
  interrupted?: string;
  attempt: number;
  pending?: Restart;
  noticeSent?: boolean;
  notices: Set<string>;
  withdraw?: boolean;
  activeTask?: string;
  calls: Map<string, string>;
  outcomes: Map<string, string>;
  unfinished: boolean;
  ended?: string;
};
const RESTART = Symbol.for("actspace.agent-service.restart");
export function fields(data: RuntimeJsonValue): Readonly<Record<string, RuntimeJsonValue>> {
  return data && typeof data === "object" && !Array.isArray(data) ? data as Readonly<Record<string, RuntimeJsonValue>> : {};
}

/** One fold on open, then only newly appended facts. Keep details for just the current Run. */
export function restartState(session: SessionHandle): State {
  return session.journal.project<State>(RESTART, () => ({ paused: false, recovering: false, attempt: 0,
    notices: new Set(), calls: new Map(), outcomes: new Map(), unfinished: false }), (state, event) => {
    if (event.type === TASK_EVENT || event.type === QUEUE_EVENT || event.type === RUN_EVENT) {
      const d = event.data;
      validateSchedulingEvent(event.type, d);
      if (d.sessionId !== session.header.sessionId) return state;
      switch (d.op) {
        case "pause": state.paused = true; break;
        case "stop":
          state.stopped = d.runId; state.paused = true;
          if (state.activeTask === d.taskId || state.pending?.taskId === d.taskId) state.withdraw = state.notices.size > 0;
          if (state.pending?.taskId === d.taskId) state.pending = undefined;
          break;
        case "resume": state.paused = false; state.recovering = false; break;
        case "recover":
          state.recovering = true;
          if (state.active) { state.interrupted = state.active; state.active = undefined; }
          break;
        case "restart": state.pending = d; state.interrupted = undefined; state.noticeSent = false; break;
        case "cancel":
          if (state.pending?.taskId === d.taskId) { state.pending = undefined; state.withdraw = state.notices.size > 0; }
          break;
        case "start":
          state.activeTask = d.taskId;
          state.attempt = state.pending?.taskId === d.taskId ? state.pending.attempt : 0;
          state.pending = undefined; state.interrupted = undefined; state.active = d.runId;
          state.ended = undefined; state.calls.clear(); state.outcomes.clear(); state.unfinished = false;
          break;
        case "finish":
          if (d.outcome === "cancelled" && state.attempt > 0) state.withdraw = state.notices.size > 0;
          if (d.outcome === "interrupted") { state.interrupted = d.runId; state.recovering = true; }
          else { state.attempt = 0; state.interrupted = undefined; if (d.outcome !== "completed") state.paused = true; }
          state.active = undefined;
          break;
        case "operation-finish":
          if (d.outcome !== "completed") state.paused = true;
          if (state.pending?.taskId === d.taskId && d.outcome === "cancelled") {
            state.pending = undefined;
            state.withdraw = state.notices.size > 0;
          }
          break;
      }
    } else if (event.type === "agent/inbox/spliced") {
      const { operation, messageId } = fields(event.data);
      if (typeof messageId !== "string") return state;
      if (operation === "enqueue" && messageId === state.pending?.messageId) {
        state.noticeSent = true;
        state.notices.add(messageId);
      } else if (operation !== "enqueue") state.notices.delete(messageId);
      if (!state.notices.size) state.withdraw = false;
    } else if (state.active) recordOutcome(state, event);
    return state;
  });
}

function recordOutcome(state: State, event: SessionEventEnvelopeV1): void {
  const d = fields(event.data);
  const id = String(d.callId ?? d.toolCallId);
  if (event.type === "tool/call") {
    const args = fields(d.args);
    const label = args.path ?? args.file_path ?? args.command;
    // Do not repeat arbitrary tool arguments, environment assignments or multiline output.
    const detail = typeof label === "string" && /^[\p{L}\p{N} ./_-]{1,120}$/u.test(label)
      && !/token|secret|password|api[-_ ]?key/i.test(label) ? label : id;
    state.calls.set(id, String(d.name ?? "工具") + "（" + detail + "）");
  }
  if (event.type === "tool/recovery-outcome") state.outcomes.set(id, d.outcome === "not-started" ? "没有执行" : "已开始，结果未知");
  if (event.type === "assistant/message" && d.finishReason === "aborted") state.unfinished = true;
  if (event.type === "turn/end" && typeof d.reason === "string") state.ended = d.reason;
}

export function restartNotice(state: State): string {
  return ["上一轮因为服务重启被打断。", ...[...state.outcomes].map(([id, outcome]) =>
    `${state.calls.get(id) ?? "工具（" + id + "）"}${outcome}。`),
    ...(state.unfinished ? ["上一段回复没有发完。"] : []), "先检查现在的状态，再决定接着做还是重做。"].join("\n");
}
