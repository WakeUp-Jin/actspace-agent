import { describe, expect, it } from "vitest";
import { buildBoardTree, rollupStatus, summarizeBoardTasks, EMPTY_BOARD_ROLLUP, type BoardTask } from "../space/board";

const at = "2026-12-06T08:00:00.000Z";
const task = (id: string, status: BoardTask["status"], extra: Partial<BoardTask> = {}): BoardTask => ({
  id, title: id, detail: "", status, createdAt: at, updatedAt: at,
  ...(status === "planned" ? {} : { assignee: "agt_a" }), ...extra,
});

/**
 * T1 登录改造
 * ├─ T2 后端          T4 done · T5 in-progress · T6 planned
 * ├─ T3 前端          T7 blocked · T8 cancelled
 * └─ T10 文档（取消）  T11 done · T12 cancelled
 * T9 单独的一条（assigned）
 */
const tasks: BoardTask[] = [
  task("T1", "planned"),
  task("T2", "planned", { parent: "T1" }),
  task("T3", "planned", { parent: "T1" }),
  task("T4", "done", { parent: "T2" }),
  task("T5", "in-progress", { parent: "T2", assignee: "agt_b" }),
  task("T6", "planned", { parent: "T2" }),
  task("T7", "blocked", { parent: "T3" }),
  task("T8", "cancelled", { parent: "T3" }),
  task("T9", "assigned"),
  task("T10", "cancelled", { parent: "T1" }),
  task("T11", "done", { parent: "T10" }),
  task("T12", "cancelled", { parent: "T10" }),
];

describe("buildBoardTree", () => {
  const tree = buildBoardTree(tasks);

  it("orders roots and children by task number, not by text", () => {
    expect(tree.roots.map((item) => item.id)).toEqual(["T1", "T9"]);
    expect(tree.childrenOf("T1").map((item) => item.id)).toEqual(["T2", "T3", "T10"]);
    expect(buildBoardTree([...tasks].reverse()).childrenOf("T1").map((item) => item.id)).toEqual(["T2", "T3", "T10"]);
    expect(tree.childrenOf("T9")).toEqual([]);
  });

  it("counts a group's uncancelled leaves by status; a cancelled task and everything under it is left out", () => {
    expect(tree.rollupOf("T2")).toEqual({ ...EMPTY_BOARD_ROLLUP, done: 1, "in-progress": 1, planned: 1, total: 3 });
    expect(tree.rollupOf("T3")).toEqual({ ...EMPTY_BOARD_ROLLUP, blocked: 1, total: 1 });
    expect(tree.rollupOf("T1")).toEqual({ ...EMPTY_BOARD_ROLLUP, done: 1, "in-progress": 1, planned: 1, blocked: 1, total: 4 });
    expect(tree.summary).toEqual({ ...EMPTY_BOARD_ROLLUP, done: 1, "in-progress": 1, planned: 1, blocked: 1, assigned: 1, total: 5 });
    expect(tree.rollupOf("T9")).toBeUndefined();
    expect(tree.rollupOf("T10")).toBeUndefined();
  });

  it("derives a group's status from its leaves and keeps a leaf's own", () => {
    expect(tree.statusOf("T1")).toBe("in-progress");
    expect(tree.statusOf("T3")).toBe("blocked");
    expect(tree.statusOf("T2")).toBe("in-progress");
    expect(tree.statusOf("T10")).toBe("cancelled");
    expect(tree.statusOf("T6")).toBe("planned");
    expect(tree.statusOf("T404")).toBeUndefined();
    expect([tree.isGroup("T1"), tree.isGroup("T6"), tree.isGroup("T10")]).toEqual([true, false, false]);
  });

  it("a task whose children are all cancelled is a leaf again", () => {
    const again = buildBoardTree([task("T1", "planned"), task("T2", "cancelled", { parent: "T1" })]);
    expect(again.isGroup("T1")).toBe(false);
    expect(again.statusOf("T1")).toBe("planned");
    expect(again.summary).toEqual({ ...EMPTY_BOARD_ROLLUP, planned: 1, total: 1 });
  });

  it("gives the path from the root and the tasks of a member", () => {
    expect(tree.pathOf("T5").map((item) => item.id)).toEqual(["T1", "T2"]);
    expect(tree.pathOf("T1")).toEqual([]);
    expect(tree.tasksOf("agt_b").map((item) => item.id)).toEqual(["T5"]);
    expect(tree.tasksOf("agt_nobody")).toEqual([]);
  });

  it("treats a task whose parent is missing as a root and survives a parent cycle", () => {
    const odd = buildBoardTree([
      task("T1", "assigned", { parent: "T99" }),
      task("T2", "assigned", { parent: "T3" }),
      task("T3", "assigned", { parent: "T2" }),
    ]);
    expect(odd.roots.map((item) => item.id)).toEqual(["T1"]);
    expect(odd.summary.total).toBe(1);
    expect(odd.pathOf("T2").map((item) => item.id)).toEqual(["T3"]);
  });
});

describe("rollupStatus", () => {
  const of = (part: Partial<typeof EMPTY_BOARD_ROLLUP>) => rollupStatus({ ...EMPTY_BOARD_ROLLUP, ...part });
  it("follows K13: all done, then in progress, then blocked, then assigned, otherwise planned", () => {
    expect(of({ done: 3, total: 3 })).toBe("done");
    expect(of({ "in-progress": 1, blocked: 1, planned: 3, total: 5 })).toBe("in-progress");
    expect(of({ blocked: 1, done: 5, total: 6 })).toBe("blocked");
    expect(of({ assigned: 1, planned: 2, total: 3 })).toBe("assigned");
    expect(of({ done: 2, planned: 1, total: 3 })).toBe("planned");
    expect(of({ planned: 2, total: 2 })).toBe("planned");
  });
});

describe("statistics on a tree", () => {
  it("count leaves only: groups are not counted again, cancelled groups not at all", () => {
    const summary = summarizeBoardTasks(tasks);
    expect(summary.total).toBe(8);
    expect(summary.byStatus).toEqual({ planned: 1, assigned: 1, "in-progress": 1, done: 2, blocked: 1, cancelled: 2 });
  });

  it("measures done time from when the task was handed out", () => {
    const summary = summarizeBoardTasks([
      task("T1", "done", { assignedAt: "2026-12-06T09:00:00.000Z", doneAt: "2026-12-06T09:10:00.000Z" }),
    ]);
    expect(summary.averageDoneMs).toBe(10 * 60_000);
  });
});
