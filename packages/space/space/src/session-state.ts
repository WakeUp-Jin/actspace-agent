import { isAbsolute, resolve } from "node:path";
import { isBackgroundWake, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { SessionHandle } from "@actspace/session-persistence";
import { RUN_EVENT, TASK_EVENT, QUEUE_EVENT, type RunEvent, type TaskEvent } from "@actspace/agent-service";
import type { SpaceResultOutcome } from "@actspace/shared";

export type FinishedRun = {
  readonly id: string;
  readonly notificationKey?: string;
  readonly noticeRunId?: string;
  readonly wake: boolean;
  readonly outcome: SpaceResultOutcome;
  readonly reply: string;
  readonly failure?: string;
};
/** A file a session handed over with a successful `present` call, path already made absolute. */
export type PresentedFile = { readonly callId: string; readonly path: string; readonly at: string };
export type SessionFacts = {
  readonly pendingTasks: Map<string, boolean>;
  /** Space mail actually claimed by the current Run, including its interrupted predecessors. */
  readonly claimedCallIds: Set<string>;
  pendingRestart?: { taskId: string; noticeRunId: string };
  running?: { id: string; wake: boolean; noticeRunId?: string };
  finished?: FinishedRun;
  readonly notifications: FinishedRun[];
  paused: boolean;
  reply: string;
  reason?: string;
  failure?: string;
  readonly approvals: Map<string, { readonly at: number; readonly runId: string }>;
  /** The workspace root in force right now (header cwd, then `session/workspace-set`); relative `present` paths resolve against it. */
  workspaceRoot: string;
  /** `present` results not yet written to the Space's delivery record. The Space service drains it (splice) after each change. */
  readonly deliveries: PresentedFile[];
};
const FACTS = Symbol.for("actspace.space.session-facts");
export function sessionFacts(session: SessionHandle): SessionFacts {
  return session.journal.project(
    FACTS,
    (): SessionFacts => ({
      pendingTasks: new Map(),
      claimedCallIds: new Set(),
      paused: false,
      reply: "",
      notifications: [],
      approvals: new Map(),
      workspaceRoot: session.header.cwd ?? "",
      deliveries: [],
    }),
    (state, event) => {
      if (event.type === TASK_EVENT) {
        const d = event.data as TaskEvent;
        if (d.op === "restart") {
          state.pendingTasks.set(d.taskId, true);
          if (state.finished?.id !== d.runId) state.claimedCallIds.clear();
          // A continuation counts as another wake, but answers the same delivery.
          state.pendingRestart = { taskId: d.taskId, noticeRunId: state.finished?.id === d.runId
            ? state.finished.noticeRunId ?? d.runId : d.runId };
        }
        if (d.op === "stop") { state.paused = true; state.pendingTasks.delete(d.taskId); }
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
          if (state.pendingRestart?.taskId !== d.taskId) state.claimedCallIds.clear();
          state.running = { id: d.runId, wake: state.pendingTasks.get(d.taskId) === true,
            ...(state.pendingRestart?.taskId === d.taskId ? { noticeRunId: state.pendingRestart.noticeRunId } : {}) };
          state.pendingRestart = undefined;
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
            ...(state.running?.noticeRunId ? { noticeRunId: state.running.noticeRunId } : {}),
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
                ? { failure: typeof value.error === "string" ? value.error : "Run failed; see session transcript." }
                : {}),
          };
          state.notifications.push(state.finished);
          state.running = undefined;
          if (d.outcome !== "interrupted") state.claimedCallIds.clear();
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
      } else if (event.type === "agent/inbox/spliced" && state.running) {
        const data = record(event.data);
        if (data.operation === "claim" && data.source === "agent_message") {
          const taskId = record(data.notice).taskId;
          if (typeof taskId === "string" && taskId.startsWith("space:")) state.claimedCallIds.add(taskId.slice(6));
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
      } else if (event.type === "session/workspace-set") {
        const root = record(event.data).workspaceRoot;
        if (typeof root === "string" && root.trim()) state.workspaceRoot = root;
      } else if (event.type === "tool/result") {
        collectPresented(state, event.time, record(event.data));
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
/**
 * A successful `present` result lists the files in `detail` (label `present`): paths relative to the session's real workspace
 * root, or absolute when outside it. Turned into absolute paths here with the root in force when the call happened, so a
 * member in its own worktree (whose root is the worktree) and a later workspace change both resolve correctly.
 */
function collectPresented(state: SessionFacts, at: string, data: Readonly<Record<string, RuntimeJsonValue>>): void {
  if (data.name !== "present" || data.status !== "completed" || typeof data.callId !== "string" || !Array.isArray(data.detail)) return;
  for (const entry of data.detail) {
    const detail = record(entry);
    if (detail.label !== "present") continue;
    const files = record(detail.value).files;
    if (!Array.isArray(files)) continue;
    for (const file of files) {
      const path = record(file).path;
      if (typeof path !== "string" || !path.trim()) continue;
      if (!isAbsolute(path) && !state.workspaceRoot) continue;
      state.deliveries.push({ callId: data.callId, path: isAbsolute(path) ? path : resolve(state.workspaceRoot, path), at });
    }
  }
}
