import { isDeepStrictEqual } from "node:util";
import type { SessionHandle } from "@actspace/session-persistence";
import { validMode, type ServiceCall } from "@actspace/shared/host-protocol";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";

type Route = Readonly<Pick<ServiceCall, "callId" | "binding" | "sender" | "context" | "permissionMode">>;
type State = {
  pending: Map<string, Route>;
  running?: { runId: string; taskId: string; route: Route };
  interrupted?: { taskId: string; route: Route };
};
const memberCalls = Symbol.for("actspace.agent-runtime.memberCalls");
function record(value: RuntimeJsonValue | undefined): value is Record<string, RuntimeJsonValue> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Fold from the assigned task, never from the session's newest submission. A
 * continuation inherits the interrupted task's route, even after a cold open. */
export function memberCallsOf(session: SessionHandle) {
  const binding = session.header.space?.binding;
  if (!binding) return;
  return session.journal.project<State>(memberCalls, () => ({ pending: new Map() }), (state, event) => {
    const d = event.data;
    if (!record(d) || d.sessionId !== session.header.sessionId) return state;
    if (event.type === "plugin/actspace.agent-service/task" && typeof d.taskId === "string") {
      if (d.op === "accept" && record(d.content) && record(d.content.serviceCall)) {
        const { callId, sender, context, permissionMode, binding: declared } = d.content.serviceCall;
        if (typeof callId === "string" && callId === d.submissionId && typeof sender === "string"
          && validMode(permissionMode) && isDeepStrictEqual(binding, declared))
          state.pending.set(d.taskId, Object.freeze({ callId, binding, sender, context, permissionMode }));
      }
      if (d.op === "restart" && state.interrupted && state.interrupted.taskId === d.continuationOf) {
        state.pending.set(d.taskId, state.interrupted.route);
        state.interrupted = undefined;
      }
      if (d.op === "claim" || d.op === "cancel" || d.op === "stop" || d.op === "operation-finish")
        state.pending.delete(d.taskId);
    }
    if (event.type === "plugin/actspace.agent-service/run" && d.op === "start"
      && typeof d.runId === "string" && typeof d.taskId === "string") {
      const route = state.pending.get(d.taskId);
      state.running = route && { runId: d.runId, taskId: d.taskId, route };
      state.interrupted = undefined;
    }
    const recovery = event.type === "plugin/actspace.agent-service/queue" && d.op === "recover";
    if (state.running && (recovery || (event.type === "plugin/actspace.agent-service/run"
      && d.op === "finish" && d.runId === state.running.runId))) {
      if (recovery || d.outcome === "interrupted") state.interrupted = state.running;
      state.running = undefined;
    }
    return state;
  });
}
