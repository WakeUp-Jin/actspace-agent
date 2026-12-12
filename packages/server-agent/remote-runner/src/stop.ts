import type { TaskSnapshot } from "@actspace/shared/runtime-v2";
import { isTransient } from "./format.js";
import { stoppedSubmissions, type StopTarget } from "./state.js";
import type { RemoteServerPort, RemoteSession } from "./types.js";

export async function confirmStop(port: RemoteServerPort, target: StopTarget, waitMs: number, pollMs: number): Promise<boolean> {
  const { sessionId, submissionId, hostId } = target.primary;
  const submissions = new Set([submissionId, ...target.inserts.map(insert => insert.submissionId)]);
  const deadline = Date.now() + waitMs;
  const command = (op: Record<string, unknown>) => port.call(hostId, "tasks.command", { sessionId, ...op });
  do {
    if (port.status(hostId) === "connected") {
      try {
        const { snapshot } = await command({ op: "snapshot" }) as { snapshot: TaskSnapshot };
        const ids = new Set<string>();
        const missing = new Set(submissions);
        // Task records are in acceptance order. Follow only our own continuation chain.
        for (const task of snapshot.tasks) {
          if (missing.delete(task.submissionId) ||
              (task.continuationOf && ids.has(task.continuationOf) && task.submissionId.startsWith("restart:"))) ids.add(task.taskId);
        }
        const running = snapshot.runs.find(run => run.state === "running" && ids.has(run.taskId));
        const pending = snapshot.tasks.find(task => ids.has(task.taskId) && task.state === "pending");
        if (running) await command({ op: "stop", runId: running.runId });
        else if (pending) await command({ op: "cancel", taskId: pending.taskId, revision: snapshot.revision });
        else if (!missing.size && !snapshot.tasks.some(task => ids.has(task.taskId) && (task.state === "claimed" ||
          (task.state === "interrupted" && !snapshot.tasks.some(next => ids.has(next.taskId) && next.continuationOf === task.taskId))))) return true;
      } catch (error) {
        if (!isTransient(error) && !/REVISION|NOT_ACTIVE|NOT_PENDING/.test(String(error))) throw error;
      }
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(pollMs, Math.max(0, deadline - Date.now()))));
  } while (Date.now() < deadline);
  return false;
}

/** Reconnect is allowed to reconcile a stop even when the local queue stays paused. */
export async function reconcileRemoteStops(session: RemoteSession, port: RemoteServerPort, waitMs = 1000, pollMs = 100): Promise<void> {
  const stops = stoppedSubmissions(session);
  for (const [id, target] of stops) {
    if (port.status(target.primary.hostId) === "connected" && await confirmStop(port, target, waitMs, pollMs)) stops.delete(id);
  }
}
