import type { TaskRecord, TaskSnapshot } from "@actspace/shared/runtime-v2";
import { isTransient } from "./format.js";
import { stoppedSubmissions, type StopTarget } from "./state.js";
import type { RemoteServerPort, RemoteSession } from "./types.js";

// Only a complete, paused chain proves exhaustion. Missing events may still arrive.
function exhausted(snapshot: TaskSnapshot, task: TaskRecord): boolean {
  if (!snapshot.paused || task.state !== "interrupted") return false;
  let current = task;
  for (let attempt = 0; attempt < 3; attempt++) {
    const previous = snapshot.tasks.find(item => item.taskId === current.continuationOf);
    if (!previous?.runId || previous.state !== "interrupted" || current.submissionId !== `restart:${previous.runId}`) return false;
    current = previous;
  }
  return true;
}

/** Claimed steering shares its Run's continuation. A queued insert can have its own Run. */
export function restartTail(snapshot: TaskSnapshot, task: TaskRecord): TaskRecord | "exhausted" | undefined {
  if (task.state !== "interrupted") return task;
  const owner = snapshot.runs.find(run => run.runId === task.runId)?.taskId ?? task.taskId;
  let current = snapshot.tasks.find(item => item.taskId === owner);
  const seen = new Set<string>();
  while (current?.state === "interrupted") {
    if (seen.has(current.taskId)) return;
    seen.add(current.taskId);
    if (exhausted(snapshot, current)) return "exhausted";
    const { taskId, runId } = current;
    current = snapshot.tasks.find(item => item.continuationOf === taskId && item.submissionId === `restart:${runId}`);
  }
  return current;
}

export function confirmStop(port: RemoteServerPort, target: StopTarget, waitMs: number, pollMs: number): Promise<boolean> {
  // The session projection owns this target even when different plugin copies observe it.
  return target.confirming ??= checkStop(port, target, waitMs, pollMs).finally(() => { delete target.confirming; });
}

async function checkStop(port: RemoteServerPort, target: StopTarget, waitMs: number, pollMs: number): Promise<boolean> {
  const { sessionId, submissionId, hostId } = target.primary;
  const submissions = new Set([submissionId, ...target.inserts.map(insert => insert.submissionId)]);
  const deadline = Date.now() + waitMs;
  const expired = new Error("等待停止确认超时");
  const command = async (op: Record<string, unknown>) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw expired;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        port.call(hostId, "tasks.command", { sessionId, ...op }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(expired), remaining); }),
      ]);
    } finally { clearTimeout(timer); }
  };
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
        else if (!missing.size && snapshot.tasks.every(task => {
          if (!submissions.has(task.submissionId)) return true;
          const tail = restartTail(snapshot, task);
          return tail === "exhausted" || !!tail && ["completed", "failed", "cancelled"].includes(tail.state);
        })) return true;
      } catch (error) {
        if (error === expired) return false;
        if (!isTransient(error) && !/REVISION|NOT_ACTIVE|NOT_PENDING/.test(String(error))) throw error;
      }
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(pollMs, Math.max(0, deadline - Date.now()))));
  } while (Date.now() < deadline);
  return false;
}

/** Reconnect is allowed to reconcile a stop even when the local queue stays paused. */
export async function reconcileRemoteStops(session: RemoteSession, port: RemoteServerPort | undefined, waitMs = 1000, pollMs = 100, taskId?: string): Promise<boolean> {
  const stops = stoppedSubmissions(session);
  let confirmed = true;
  for (const [id, target] of stops) {
    if (taskId && taskId !== target.taskId) continue;
    if (port?.status(target.primary.hostId) === "connected" && await confirmStop(port, target, waitMs, pollMs).catch(() => false)) stops.delete(id);
    else confirmed = false;
  }
  return confirmed;
}
