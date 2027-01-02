import { describe, expect, it } from "vitest";
import { buildBoardTree, type BoardTask } from "@actspace/shared";
import { boardTreeOf, taskPathText } from "../components/space/model/board-tree";
import {
  BOARD_CHILD_PAGE, BOARD_EXPAND_ALL_MAX, BOARD_ROOT, INITIAL_BOARD_VIEW, boardFilterOf, boardRows, boardSections, revealBoardTask, showMoreBoardRows, toggleBoardGroup,
  type BoardRow, type BoardView,
} from "../components/space/panel/board-rows";
import { makeTask } from "./space-panel-fixtures";

const planned = (id: string, parent?: string, over: Partial<BoardTask> = {}): BoardTask => {
  const { assignee: _assignee, ...task } = makeTask(id, "", { status: "planned", ...(parent ? { parent } : {}), ...over });
  return over.assignee ? { ...task, assignee: over.assignee } : task;
};

/**
 * T1 登录改造
 *   T2 后端：T3 做完、T4 进行中、T5 卡住、T6 待派
 *   T7 前端：T8 做完（整组做完）
 *   T9 文档（待派）
 * T10 单独一条，已派
 * T11 做完
 * T12 取消
 */
const TASKS: BoardTask[] = [
  planned("T1"),
  planned("T2", "T1"),
  planned("T3", "T2", { status: "done", assignee: "a" }),
  planned("T4", "T2", { status: "in-progress", assignee: "a" }),
  planned("T5", "T2", { status: "blocked", assignee: "b" }),
  planned("T6", "T2"),
  planned("T7", "T1"),
  planned("T8", "T7", { status: "done", assignee: "b" }),
  planned("T9", "T1"),
  planned("T10", undefined, { status: "assigned", assignee: "a" }),
  planned("T11", undefined, { status: "done", assignee: "a" }),
  planned("T12", undefined, { status: "cancelled" }),
];
const tree = buildBoardTree(TASKS);
const ALL: BoardView = { ...INITIAL_BOARD_VIEW, unfinishedOnly: false };

const sketch = (rows: readonly BoardRow[]): string[] =>
  rows.map((row) => (row.kind === "more" ? `${"  ".repeat(row.depth - 1)}… ${row.parent || "root"}` : `${"  ".repeat(row.depth - 1)}${row.kind === "group" ? (row.open ? "▾" : "▸") : "·"} ${row.task.id} ${row.status}`));

describe("boardRows", () => {
  it("by default shows what is not finished: the first level is open, deeper groups are closed", () => {
    expect(sketch(boardRows(tree, INITIAL_BOARD_VIEW))).toEqual([
      "▾ T1 in-progress",
      "  ▸ T2 in-progress",
      "  · T9 planned",
      "· T10 assigned",
    ]);
  });

  it("a group carries the progress counted from the leaves below it", () => {
    const [root, backend] = boardRows(tree, INITIAL_BOARD_VIEW);
    expect(root).toMatchObject({ kind: "group", rollup: { done: 2, total: 6, blocked: 1, planned: 2 } });
    expect(backend).toMatchObject({ kind: "group", rollup: { done: 1, total: 4, blocked: 1 } });
  });

  it("opening a group shows its unfinished children; finished ones stay out until the filter is off", () => {
    const open = toggleBoardGroup(INITIAL_BOARD_VIEW, "T2", true);
    expect(sketch(boardRows(tree, open))).toEqual([
      "▾ T1 in-progress",
      "  ▾ T2 in-progress",
      "    · T4 in-progress",
      "    · T5 blocked",
      "    · T6 planned",
      "  · T9 planned",
      "· T10 assigned",
    ]);
    expect(sketch(boardRows(tree, { ...open, unfinishedOnly: false }))).toEqual([
      "▾ T1 in-progress",
      "  ▾ T2 in-progress",
      "    · T3 done",
      "    · T4 in-progress",
      "    · T5 blocked",
      "    · T6 planned",
      "  ▸ T7 done",
      "  · T9 planned",
      "· T10 assigned",
      "· T11 done",
      "· T12 cancelled",
    ]);
  });

  it("closing the first level hides everything below it", () => {
    expect(sketch(boardRows(tree, toggleBoardGroup(ALL, "T1", false)))).toEqual(["▸ T1 in-progress", "· T10 assigned", "· T11 done", "· T12 cancelled"]);
  });

  it("only one status: the groups on the way are open without being clicked", () => {
    const view: BoardView = { ...INITIAL_BOARD_VIEW, status: "blocked" };
    expect(boardFilterOf(view, tree)).toBe("blocked");
    expect(sketch(boardRows(tree, view))).toEqual(["▾ T1 in-progress", "  ▾ T2 in-progress", "    · T5 blocked"]);
    // Nothing is blocked any more: the choice no longer counts, the list falls back to the other filter.
    const calm = buildBoardTree(TASKS.map((task) => (task.id === "T5" ? { ...task, status: "in-progress" as const } : task)));
    expect(boardFilterOf(view, calm)).toBe("unfinished");
  });

  it("only the done: finished tasks and the groups holding them, whatever the unfinished switch says", () => {
    expect(sketch(boardRows(tree, { ...INITIAL_BOARD_VIEW, status: "done" }))).toEqual([
      "▾ T1 in-progress",
      "  ▾ T2 in-progress",
      "    · T3 done",
      "  ▾ T7 done",
      "    · T8 done",
      "· T11 done",
    ]);
  });

  it("only one status with more tasks than the bound: only the first level opens by itself", () => {
    const many = [planned("T1"), planned("T2", "T1"), ...Array.from({ length: BOARD_EXPAND_ALL_MAX + 1 }, (_, index) => planned(`T${index + 3}`, "T2"))];
    expect(sketch(boardRows(buildBoardTree(many), { ...INITIAL_BOARD_VIEW, status: "planned" }))).toEqual(["▾ T1 planned", "  ▸ T2 planned"]);
  });

  it("a cancelled task with tasks under it is a group without progress; a task whose children are all cancelled is a plain row again", () => {
    const tasks = [planned("T1", undefined, { status: "cancelled" }), planned("T2", "T1", { status: "done", assignee: "a" }), planned("T3"), planned("T4", "T3", { status: "cancelled" })];
    const rows = boardRows(buildBoardTree(tasks), { ...ALL, open: new Map([["T1", true]]) });
    expect(sketch(rows)).toEqual(["▾ T1 cancelled", "  · T2 done", "▾ T3 planned", "  · T4 cancelled"]);
    expect(rows[0]).toMatchObject({ rollup: undefined });
    expect(sketch(boardRows(buildBoardTree(tasks), INITIAL_BOARD_VIEW))).toEqual(["· T3 planned"]);
  });
});

describe("boardSections", () => {
  const ids = (rows: readonly BoardRow[]): string[] => rows.map((row) => (row.kind === "more" ? `…${row.parent}` : row.task.id));

  it("cuts the rows at every first-level group; first-level tasks between groups share one headless section", () => {
    const sections = boardSections(boardRows(tree, toggleBoardGroup(ALL, "T2", true)));
    expect(sections.map((section) => [section.head?.task.id ?? null, ids(section.rows)])).toEqual([
      ["T1", ["T2", "T3", "T4", "T5", "T6", "T7", "T9"]],
      [null, ["T10", "T11", "T12"]],
    ]);
    expect(new Set(sections.map((section) => section.key)).size).toBe(sections.length);
  });

  it("a closed group is a section with nothing under it; the first-level page marker goes with the loose rows", () => {
    const flat = [planned("T1"), planned("T2", "T1"), ...Array.from({ length: 60 }, (_, index) => planned(`T${index + 3}`))];
    const sections = boardSections(boardRows(buildBoardTree(flat), toggleBoardGroup(INITIAL_BOARD_VIEW, "T1", false)));
    expect(sections).toHaveLength(2);
    expect(sections[0]).toMatchObject({ key: "T1", rows: [] });
    expect(sections[1]!.head).toBeNull();
    expect(sections[1]!.rows.at(-1)).toMatchObject({ kind: "more", parent: BOARD_ROOT });
  });
});

describe("many children under one task", () => {
  const many = [planned("T1"), ...Array.from({ length: 130 }, (_, index) => planned(`T${index + 2}`, "T1"))];
  const big = buildBoardTree(many);

  it("mounts one page, then one more each time the end is reached", () => {
    const first = boardRows(big, INITIAL_BOARD_VIEW);
    expect(first).toHaveLength(1 + BOARD_CHILD_PAGE + 1);
    expect(first.at(-1)).toEqual({ kind: "more", parent: "T1", depth: 2, limit: BOARD_CHILD_PAGE });
    const second = boardRows(big, showMoreBoardRows(INITIAL_BOARD_VIEW, "T1"));
    expect(second).toHaveLength(1 + 2 * BOARD_CHILD_PAGE + 1);
    const third = boardRows(big, showMoreBoardRows(showMoreBoardRows(INITIAL_BOARD_VIEW, "T1"), "T1"));
    expect(third).toHaveLength(1 + 130);
    expect(third.some((row) => row.kind === "more")).toBe(false);
  });

  it("the first level is paged the same way", () => {
    const flat = buildBoardTree(Array.from({ length: 60 }, (_, index) => planned(`T${index + 1}`)));
    expect(boardRows(flat, INITIAL_BOARD_VIEW).at(-1)).toEqual({ kind: "more", parent: BOARD_ROOT, depth: 1, limit: BOARD_CHILD_PAGE });
  });

  it("jumping to a task far down mounts the page it is on", () => {
    const view = revealBoardTask(big, INITIAL_BOARD_VIEW, "T120");
    expect(view.limits.get("T1")).toBe(150);
    expect(boardRows(big, view).some((row) => row.kind !== "more" && row.task.id === "T120")).toBe(true);
  });
});

describe("revealBoardTask", () => {
  it("opens every level above the task and leaves the filter alone when the task is already visible", () => {
    const view = revealBoardTask(tree, toggleBoardGroup(INITIAL_BOARD_VIEW, "T1", false), "T5");
    expect(view.unfinishedOnly).toBe(true);
    expect([...view.open]).toEqual([["T1", true], ["T2", true]]);
    expect(sketch(boardRows(tree, view))).toContain("    · T5 blocked");
  });

  it("turns the filter off when the task, or a group above it, is hidden by it", () => {
    const view = revealBoardTask(tree, { ...INITIAL_BOARD_VIEW, status: "blocked" }, "T8");
    expect(view).toMatchObject({ unfinishedOnly: false, status: null });
    expect(sketch(boardRows(tree, view))).toContain("    · T8 done");
  });

  it("leaves the view alone for an id that is not on the board", () => {
    expect(revealBoardTask(tree, INITIAL_BOARD_VIEW, "T99")).toBe(INITIAL_BOARD_VIEW);
  });
});

describe("boardTreeOf / taskPathText", () => {
  it("builds the tree once per task list", () => {
    expect(boardTreeOf(TASKS)).toBe(boardTreeOf(TASKS));
    expect(boardTreeOf([...TASKS])).not.toBe(boardTreeOf(TASKS));
  });

  it("writes the levels above a task from the root down; nothing for a first-level task", () => {
    expect(taskPathText(tree, "T5")).toBe("T1 任务 T1 › T2 任务 T2");
    expect(taskPathText(tree, "T10")).toBe("");
  });
});
