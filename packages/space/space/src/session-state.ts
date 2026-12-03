import { isBackgroundWake, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { SessionHandle } from "@actspace/session-persistence";
import { RUN_EVENT, TASK_EVENT, QUEUE_EVENT, type RunEvent, type TaskEvent } from "@actspace/agent-service";
import type { SpaceResultOutcome } from "@actspace/shared";

export type FinishedRun = {
  readonly id: string;
  readonly notificationKey?: string;
  readonly wake: boolean;
  readonly outcome: SpaceResultOutcome;
  readonly reply: string;
  readonly failure?: string;
};
export type SessionFacts = {
  readonly pendingTasks: Map<string, boolean>;
  running?: { id: string; wake: boolean };
  finished?: FinishedRun;
  readonly notifications: FinishedRun[];
  paused: boolean;
  reply: string;
  reason?: string;
  failure?: string;
  readonly approvals: Map<string, { readonly at: number; readonly runId: string }>;
};
const FACTS = Symbol.for("actspace.space.session-facts");
export function sessionFacts(session: SessionHandle): SessionFacts {
  return session.journal.project(
    FACTS,
    (): SessionFacts => ({
      pendingTasks: new Map(),
      paused: false,
      reply: "",
      notifications: [],
      approvals: new Map(),
    }),
    (state, event) => {
      if (event.type === TASK_EVENT) {
        const d = event.data as TaskEvent;
        if (d.op === "accept") state.pendingTasks.set(d.taskId, isBackgroundWake(d.content));
        if (
          d.op === "cancel" ||
          d.op === "operation-start" ||
          d.op === "operation-finish" ||
          (d.op === "claim" && state.running?.id === d.runId)
        )
          state.pendingTasks.delete(d.taskId);
      } else if (event.type === RUN_EVENT) {
        const d = event.data as RunEvent;
        if (d.op === "start") {
          state.running = { id: d.runId, wake: state.pendingTasks.get(d.taskId) === true };
          state.pendingTasks.delete(d.taskId);
          state.reply = "";
          state.reason = undefined;
          state.failure = undefined;
        } else {
          const value = record(d.result);
          const reason = typeof value.reason === "string" ? value.reason : state.reason;
          state.finished = {
            id: d.runId,
            wake: state.running?.wake === true,
            outcome:
              reason === "step-limit"
                ? "step-limit"
                : d.outcome === "completed"
                  ? "done"
                  : d.outcome === "cancelled"
                    ? "stopped"
                    : d.outcome === "interrupted"
                      ? "interrupted"
                      : "failed",
            reply: typeof value.finalText === "string" ? value.finalText : state.reply,
            ...(state.failure
              ? { failure: state.failure }
              : d.outcome === "failed"
                ? { failure: "Run failed; see session transcript." }
                : {}),
          };
          state.notifications.push(state.finished);
          state.running = undefined;
          state.approvals.clear();
        }
      } else if (event.type === QUEUE_EVENT) {
        const d = record(event.data);
        if (d.op === "pause") state.paused = true;
        if (d.op === "resume") state.paused = false;
        if (d.op === "recover") {
          if (state.running) {
            state.finished = { ...state.running, outcome: "interrupted", reply: state.reply };
            state.notifications.push(state.finished);
          }
          state.running = undefined;
          state.paused = true;
          state.approvals.clear();
        }
      } else if (event.type === "turn/end") {
        const d = record(event.data);
        state.reason = String(d.reason);
        if (d.failure) state.failure = typeof d.failure === "string" ? d.failure : JSON.stringify(d.failure);
      } else if (event.type === "assistant/message") {
        const d = record(event.data);
        state.reply =
          typeof d.content === "string"
            ? d.content
            : Array.isArray(d.content)
              ? d.content.map((b) => record(b).text ?? "").join("")
              : "";
      } else if (event.type === "permission/asked") {
        const d = record(event.data);
        if (typeof d.requestId === "string")
          state.approvals.set(d.requestId, { at: Date.parse(String(d.requestedAt)), runId: String(d.agentRunId) });
      } else if (event.type === "permission/decided") {
        state.approvals.delete(String(record(event.data).requestId));
      }
      return state;
    },
  );
}
function record(value: RuntimeJsonValue): Readonly<Record<string, RuntimeJsonValue>> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, RuntimeJsonValue>>)
    : {};
}
