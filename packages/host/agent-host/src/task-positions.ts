import type { TaskSnapshot } from "@actspace/shared/runtime-v2";

type Index = { tasks: Map<string, number>; submissions: Map<string, number>; length: number; revision: number; last?: string };

/** Task projection appends in acceptance order. Queue movement only reorders pending IDs.
 * Keep offsets, never a task's mutable state or a session's payload. */
export class TaskPositions {
  readonly #sessions = new Map<string, Index>();

  #index({ sessionId, tasks, revision }: TaskSnapshot) {
    let index = this.#sessions.get(sessionId);
    this.#sessions.delete(sessionId);
    if (!index || revision < index.revision || tasks.length < index.length ||
        (index.length > 0 && tasks[index.length - 1]?.taskId !== index.last)) {
      index = { length: 0, revision, tasks: new Map(), submissions: new Map() };
    }
    for (let i = index.length; i < tasks.length; i++) {
      const item = tasks[i]!;
      index.tasks.set(item.taskId, i);
      if (item.submissionId) index.submissions.set(item.submissionId, i);
      index.last = item.taskId;
    }
    index.length = tasks.length;
    index.revision = revision;
    this.#sessions.set(sessionId, index);
    if (this.#sessions.size > 32) this.#sessions.delete(this.#sessions.keys().next().value!);
    return index;
  }

  bySubmission(snapshot: TaskSnapshot, id: string) {
    const pos = this.#index(snapshot).submissions.get(id);
    return pos === undefined ? undefined : snapshot.tasks[pos];
  }

  byTask(snapshot: TaskSnapshot, id: string) {
    const pos = this.#index(snapshot).tasks.get(id);
    return pos === undefined ? undefined : snapshot.tasks[pos];
  }
}
