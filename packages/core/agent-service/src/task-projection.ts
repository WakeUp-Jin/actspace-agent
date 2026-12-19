import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import { freezeRuntimeJson } from "@actspace/shared/runtime-v2";
import { TaskError, type TaskSnapshot, type TaskRecord, type RunRecord } from "./contracts.js";
import { TASK_EVENT, RUN_EVENT, QUEUE_EVENT, QUEUE_RETURN_EVENT, TASK_OWNER, validateSchedulingEvent } from "./task-events.js";

/** Keep inherited Journal facts for provenance, but never inherit executable state. */
export function projectTasks(sessionId: string, events: readonly SessionEventEnvelopeV1[], initial?: TaskSnapshot, historyGeneration = initial?.historyGeneration ?? 0): TaskSnapshot {
  const tasks = new Map<string, TaskRecord>(initial?.tasks.map(task => [task.taskId, task]));
  const submissions = new Set(initial?.tasks.map(task => task.submissionId));
  const runs = new Map<string, RunRecord>(initial?.runs.map(run => [run.runId, run]));
  let queue: string[] = [...(initial?.queue ?? [])];
  let revision = initial?.revision ?? -1;
  let paused = initial?.paused ?? false;
  const pending = (id: string) => { const task = tasks.get(id); if (task?.state !== "pending") invalid(); return task; };
  const active = (id: string) => { const run = runs.get(id); if (run?.state !== "running") invalid(); return run; };
  for (const event of events) {
    if (![TASK_EVENT, RUN_EVENT, QUEUE_EVENT, QUEUE_RETURN_EVENT].includes(event.type)) continue;
    if (event.source.ownerPluginId !== TASK_OWNER) invalid();
    const data = event.data;
    validateSchedulingEvent(event.type, data);
    if (data.sessionId !== sessionId) continue;
    revision = event.seq;
    switch (data.op) {
      case "stop": {
        const stopped = tasks.get(data.taskId);
        if (!stopped || (stopped.runId && stopped.runId !== data.runId)) invalid();
        if (stopped.state === "pending") {
          tasks.set(data.taskId, { ...stopped, state: "cancelled", targetRunId: null });
          queue = queue.filter(id => id !== data.taskId);
        }
        paused = true;
        break;
      }
      case "restart": {
        const origin = runs.get(data.runId);
        if (origin?.taskId !== data.continuationOf || origin.state !== "interrupted" ||
            tasks.has(data.taskId) || submissions.has(data.submissionId)) invalid();
        submissions.add(data.submissionId);
        tasks.set(data.taskId, { taskId: data.taskId, submissionId: data.submissionId, content: { kind: "background-wake" },
          continuationOf: data.continuationOf, acceptedSeq: event.seq, state: "pending", runId: null, targetRunId: null });
        queue.unshift(data.taskId);
        break;
      }
      case "accept": {
        if (tasks.has(data.taskId) || submissions.has(data.submissionId)) invalid();
        submissions.add(data.submissionId);
        if (data.continuationOf !== null && !["failed", "interrupted", "cancelled"].includes(tasks.get(data.continuationOf)?.state ?? "")) invalid();
        const selected = (data.configuration as { selectedSkillIds?: unknown } | undefined)?.selectedSkillIds;
        const selectedSkillIds = Array.isArray(selected) ? selected.filter((id): id is string => typeof id === "string") : [];
        tasks.set(data.taskId, { taskId: data.taskId, submissionId: data.submissionId, content: data.content,
          ...(data.configuration ? { selectedSkillIds } : {}), continuationOf: data.continuationOf, acceptedSeq: event.seq, state: "pending", runId: null, targetRunId: null });
        queue.push(data.taskId);
        break;
      }
      case "designate": {
        const task = pending(data.taskId);
        if (data.runId !== null) active(data.runId);
        tasks.set(task.taskId, { ...task, targetRunId: data.runId });
        break;
      }
      case "cancel": tasks.set(data.taskId, { ...pending(data.taskId), state: "cancelled", targetRunId: null }); queue = queue.filter(id => id !== data.taskId); break;
      case "return-steering": {
        active(data.runId);
        const returning = new Set(data.taskIds);
        const ordered = queue.filter(id => returning.has(id));
        if (ordered.length !== data.taskIds.length || ordered.some((id, index) => id !== data.taskIds[index])) invalid();
        for (const id of ordered) {
          const task = pending(id);
          if (task.targetRunId !== data.runId) invalid();
          tasks.set(id, { ...task, targetRunId: null });
        }
        queue = [...ordered, ...queue.filter(id => !returning.has(id))];
        break;
      }
      case "operation-start": {
        const task = pending(data.taskId);
        if (paused || task.targetRunId || queue[0] !== task.taskId || [...tasks.values()].some(item => item.state === "claimed")) invalid();
        tasks.set(task.taskId, { ...task, state: "claimed" }); queue = queue.filter(id => id !== task.taskId); break;
      }
      case "operation-finish": {
        const task = tasks.get(data.taskId);
        if (task?.state !== "claimed" || task.runId !== null) invalid();
        tasks.set(task.taskId, { ...task, state: data.outcome, ...(data.result !== undefined ? { result: data.result } : {}) });
        if (data.outcome !== "completed") paused = true;
        break;
      }
      case "start": {
        const task = pending(data.taskId);
        if (paused || runs.has(data.runId) || [...runs.values()].some(run => run.state === "running") || task.targetRunId !== null || queue.find(id => tasks.get(id)?.targetRunId === null) !== task.taskId) invalid();
        runs.set(data.runId, { runId: data.runId, taskId: data.taskId, harness: data.harness, configuration: data.configuration, state: "running", result: null });
        break;
      }
      case "claim": {
        const task = pending(data.taskId); const run = active(data.runId);
        if (run.taskId !== task.taskId && task.targetRunId !== run.runId) invalid();
        tasks.set(task.taskId, { ...task, state: "claimed", runId: run.runId, targetRunId: null });
        queue = queue.filter(id => id !== task.taskId);
        break;
      }
      case "finish": {
        const run = active(data.runId);
        runs.set(run.runId, { ...run, state: data.outcome, result: data.result });
        for (const task of tasks.values()) {
          if (task.runId === run.runId && task.state === "claimed") tasks.set(task.taskId, { ...task, state: data.outcome });
          else if (task.targetRunId === run.runId) tasks.set(task.taskId, { ...task, targetRunId: null });
        }
        if (data.outcome !== "completed") paused = true;
        break;
      }
      case "move": {
        if (pending(data.taskId).targetRunId !== null || pending(data.beforeTaskId).targetRunId !== null || data.taskId === data.beforeTaskId) invalid();
        queue = queue.filter(id => id !== data.taskId);
        queue.splice(queue.indexOf(data.beforeTaskId), 0, data.taskId);
        break;
      }
      case "pause": paused = true; break;
      case "resume": paused = false; break;
      case "recover":
        paused = true;
        for (const run of runs.values()) if (run.state === "running") {
          runs.set(run.runId, { ...run, state: "interrupted" });
        }
        for (const task of tasks.values()) tasks.set(task.taskId, { ...task, targetRunId: null, state: task.state === "claimed" ? "interrupted" : task.state });
        break;
    }
  }
  // Records were validated individually above. A projection spans many records and
  // must not inherit the Journal's per-record byte limit.
  return freezeRuntimeJson({ sessionId, ...(historyGeneration ? { historyGeneration } : {}), revision, paused, tasks: [...tasks.values()], queue, runs: [...runs.values()] });
}
function invalid(): never { throw new TaskError("INVALID_EVENT"); }
