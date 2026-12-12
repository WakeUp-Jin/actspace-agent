import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import type { SessionHandle } from "@actspace/session-persistence";
import { isBackgroundWake, type RunOutcome, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { QUEUE_EVENT, RUN_EVENT, TASK_EVENT, validateSchedulingEvent, type TaskEvent } from "./task-events.js";

type Restart = Extract<TaskEvent, { op: "restart" }>;
type State = {
  paused: false | "manual" | "failure";
  recovering: boolean;
  queuedWakes: Set<string>;
  activeWake: boolean;
  wakeFailures: number;
  stopped: Map<string, string>;
  active?: string;
  interrupted?: string;
  attempt: number;
  pending: Map<string, Restart>;
  unsent: Map<string, string>;
  notices: Map<string, string>;
  withdraw: Set<string>;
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

export function canRestart(attempt: number, outcome: RunOutcome): boolean {
  return outcome === "interrupted" && attempt < 3;
}

function retireRestart(state: State, taskId: string) {
  state.queuedWakes.delete(taskId);
  const pending = state.pending.get(taskId);
  if (pending) state.unsent.delete(pending.messageId);
  state.pending.delete(taskId);
  for (const [id, owner] of state.notices) if (owner === taskId) state.withdraw.add(id);
}

/** Only the current run owns tool details. Reordered continuations keep their own mail. */
export function restartState(session: SessionHandle): State {
  return session.journal.project<State>(RESTART, () => ({ paused: false, recovering: false, attempt: 0,
    queuedWakes: new Set(), activeWake: false, wakeFailures: 0,
    stopped: new Map(), pending: new Map(), unsent: new Map(), notices: new Map(), withdraw: new Set(),
    calls: new Map(), outcomes: new Map(), unfinished: false }), (state, event) => {
    if (event.type === TASK_EVENT || event.type === QUEUE_EVENT || event.type === RUN_EVENT) {
      const d = event.data;
      validateSchedulingEvent(event.type, d);
      if (d.sessionId !== session.header.sessionId) return state;
      switch (d.op) {
        case "accept":
          if (isBackgroundWake(d.content)) state.queuedWakes.add(d.taskId);
          else state.wakeFailures = 0;
          break;
        case "pause": state.paused = "manual"; break;
        case "stop":
          state.stopped.set(d.runId, d.taskId);
          state.paused = "manual";
          retireRestart(state, d.taskId);
          break;
        case "resume":
          // A wake accepted together with its resume is not user intervention.
          if (!state.queuedWakes.size && !state.recovering) state.wakeFailures = 0;
          state.paused = false; state.recovering = false;
          break;
        case "recover":
          state.recovering = true;
          if (state.active) {
            if (state.activeTask && !canRestart(state.attempt, "interrupted")) retireRestart(state, state.activeTask);
            state.interrupted = state.active;
            state.active = undefined;
          }
          break;
        case "restart":
          state.pending.set(d.taskId, d);
          state.interrupted = undefined;
          for (const [id, owner] of state.notices) if (owner === d.continuationOf) state.notices.set(id, d.taskId);
          state.unsent.set(d.messageId, d.taskId);
          break;
        case "cancel": retireRestart(state, d.taskId); break;
        case "start":
          state.activeTask = d.taskId;
          state.activeWake = state.queuedWakes.delete(d.taskId) || state.pending.has(d.taskId);
          state.attempt = state.pending.get(d.taskId)?.attempt ?? 0;
          state.pending.delete(d.taskId);
          state.interrupted = undefined; state.active = d.runId;
          state.ended = undefined; state.calls.clear(); state.outcomes.clear(); state.unfinished = false;
          break;
        case "finish":
          if (d.outcome === "completed") state.wakeFailures = 0;
          else if (state.activeWake && d.outcome !== "interrupted" && !state.stopped.has(d.runId)) state.wakeFailures++;
          if (state.activeTask && !canRestart(state.attempt, d.outcome)) retireRestart(state, state.activeTask);
          if (d.outcome === "interrupted") { state.interrupted = d.runId; state.recovering = true; }
          else {
            state.attempt = 0; state.interrupted = undefined;
            if (d.outcome !== "completed") state.paused ||= d.outcome === "failed" ? "failure" : "manual";
          }
          state.active = undefined;
          break;
        case "operation-start":
          // Operations consume the task without a Run. Even a torn expiry cannot claim mail again.
          // finishOperation discards it normally, or open repairs the outstanding discards.
          retireRestart(state, d.taskId);
          break;
        case "operation-finish":
          if (d.outcome !== "completed") state.paused ||= d.outcome === "failed" ? "failure" : "manual";
          break;
      }
    } else if (event.type === "agent/inbox/spliced") {
      const { operation, messageId } = fields(event.data);
      if (typeof messageId !== "string") return state;
      const owner = state.unsent.get(messageId);
      if (operation === "enqueue" && owner) {
        state.unsent.delete(messageId);
        state.notices.set(messageId, owner);
      } else if (operation !== "enqueue") {
        state.notices.delete(messageId);
        state.withdraw.delete(messageId);
      }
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
