import { describe, expect, it } from "vitest";
import { summarizeBoardTasks, type BoardTask } from "../space/board";

const task = (id: string, status: BoardTask["status"], extra: Partial<BoardTask> = {}): BoardTask => ({
  id, title: id, detail: "", assignee: "agt_a", status, createdAt: "2026-12-06T08:00:00.000Z", updatedAt: "2026-12-06T08:00:00.000Z", ...extra,
});

describe("summarizeBoardTasks", () => {
  it("counts every status, zero included", () => {
    const summary = summarizeBoardTasks([task("T1", "assigned"), task("T2", "done"), task("T3", "done"), task("T4", "blocked")]);
    expect(summary).toMatchObject({ total: 4, byStatus: { assigned: 1, "in-progress": 0, done: 2, blocked: 1, cancelled: 0 } });
  });

  it("averages createdAt to doneAt over done tasks that have doneAt; none means no average", () => {
    expect(summarizeBoardTasks([task("T1", "in-progress")]).averageDoneMs).toBeUndefined();
    expect(summarizeBoardTasks([task("T1", "done")]).averageDoneMs).toBeUndefined();
    const summary = summarizeBoardTasks([
      task("T1", "done", { doneAt: "2026-12-06T08:10:00.000Z" }),
      task("T2", "done", { doneAt: "2026-12-06T08:20:00.000Z" }),
      task("T3", "assigned", { doneAt: "2026-12-06T09:00:00.000Z" }),
    ]);
    expect(summary.averageDoneMs).toBe(15 * 60_000);
  });
});
