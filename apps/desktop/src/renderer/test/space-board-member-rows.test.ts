import { describe, expect, it } from "vitest";
import { buildBoardTree, type BoardTask } from "@actspace/shared";
import { BOARD_MEMBERS, BOARD_MEMBERS_OPEN_MAX, BOARD_POOL, boardMemberKey, boardMemberRows, type BoardMemberRow } from "../components/space/panel/board-member-rows";
import { BOARD_CHILD_PAGE, INITIAL_BOARD_VIEW, showMoreBoardRows, toggleBoardGroup, type BoardView } from "../components/space/panel/board-rows";
import { makeTask } from "./space-panel-fixtures";

const task = (id: string, parent: string | undefined, over: Partial<BoardTask> = {}): BoardTask => {
  const { assignee: _assignee, ...rest } = makeTask(id, "", { status: "planned", ...(parent ? { parent } : {}), ...over });
  return over.assignee ? { ...rest, assignee: over.assignee } : rest;
};

/**
 * T1 登录改造
 *   T2 后端：T3 做完（a）、T4 进行中（a）、T5 卡住（b）、T6 待派
 *   T7 文档（待派）
 * T8 已派（a）、T9 做完（c）、T10 取消（b）
 * T11 取消了的分组：T12 进行中（c）——不算
 */
const TASKS: BoardTask[] = [
  task("T1", undefined, { title: "登录改造" }),
  task("T2", "T1", { title: "后端" }),
  task("T3", "T2", { status: "done", assignee: "a" }),
  task("T4", "T2", { status: "in-progress", assignee: "a" }),
  task("T5", "T2", { status: "blocked", assignee: "b" }),
  task("T6", "T2"),
  task("T7", "T1"),
  task("T8", undefined, { status: "assigned", assignee: "a" }),
  task("T9", undefined, { status: "done", assignee: "c" }),
  task("T10", undefined, { status: "cancelled", assignee: "b" }),
  task("T11", undefined, { status: "cancelled" }),
  task("T12", "T11", { status: "in-progress", assignee: "c" }),
];
const tree = buildBoardTree(TASKS);
const MEMBERS = ["a", "b", "c", "d"];
const ALL: BoardView = { ...INITIAL_BOARD_VIEW, unfinishedOnly: false };

const sketch = (rows: readonly BoardMemberRow[]): string[] => rows.map((row) => {
  if (row.kind === "member") return `${row.open ? "▾" : "▸"} ${row.agentId ?? "待派"} ${row.rollup.done}/${row.rollup.total} (${row.count})`;
  if (row.kind === "task") return `  · ${row.task.id} ${row.status}${row.path ? ` [${row.path}]` : ""}`;
  if (row.kind === "more") return `  … ${row.parent}`;
  return `idle ${row.agentIds.join(",")}`;
});

describe("boardMemberRows", () => {
  it("the pool first, then members with the blocked ones on top; members with nothing open share the last row", () => {
    expect(sketch(boardMemberRows(tree, INITIAL_BOARD_VIEW, MEMBERS))).toEqual([
      "▸ 待派 0/2 (2)",
      "▾ b 0/1 (1)",
      "  · T5 blocked [登录改造 › 后端]",
      "▾ a 1/3 (2)",
      "  · T4 in-progress [登录改造 › 后端]",
      "  · T8 assigned",
      "idle c,d",
    ]);
  });

  it("with everything shown a member whose tasks are all finished gets a group of its own instead of the last row", () => {
    expect(sketch(boardMemberRows(tree, toggleBoardGroup(ALL, BOARD_POOL, true), MEMBERS))).toEqual([
      "▾ 待派 0/2 (2)",
      "  · T6 planned [登录改造 › 后端]",
      "  · T7 planned [登录改造]",
      "▾ b 0/1 (2)",
      "  · T5 blocked [登录改造 › 后端]",
      "  · T10 cancelled",
      "▾ a 1/3 (3)",
      "  · T3 done [登录改造 › 后端]",
      "  · T4 in-progress [登录改造 › 后端]",
      "  · T8 assigned",
      "▾ c 1/1 (1)",
      "  · T9 done",
      "idle d",
    ]);
  });

  it("counts match the overview: groups and tasks under a cancelled group stay out", () => {
    const rows = boardMemberRows(tree, ALL, MEMBERS);
    const total = rows.reduce((sum, row) => sum + (row.kind === "member" ? row.rollup.total : 0), 0);
    expect(total).toBe(tree.summary.total);
    expect(rows.some((row) => row.kind === "task" && (row.task.id === "T12" || row.task.id === "T1" || row.task.id === "T2"))).toBe(false);
  });

  it("only one status: every group with such a task is open, no last row", () => {
    expect(sketch(boardMemberRows(tree, { ...INITIAL_BOARD_VIEW, status: "planned" }, MEMBERS))).toEqual([
      "▾ 待派 0/2 (2)",
      "  · T6 planned [登录改造 › 后端]",
      "  · T7 planned [登录改造]",
    ]);
    expect(sketch(boardMemberRows(tree, { ...INITIAL_BOARD_VIEW, status: "done" }, MEMBERS))).toEqual([
      "▾ a 1/3 (1)",
      "  · T3 done [登录改造 › 后端]",
      "▾ c 1/1 (1)",
      "  · T9 done",
    ]);
  });

  it("an assignee that is no longer a member still gets a group", () => {
    expect(sketch(boardMemberRows(tree, INITIAL_BOARD_VIEW, ["a"]))).toEqual([
      "▸ 待派 0/2 (2)",
      "▾ b 0/1 (1)",
      "  · T5 blocked [登录改造 › 后端]",
      "▾ a 1/3 (2)",
      "  · T4 in-progress [登录改造 › 后端]",
      "  · T8 assigned",
    ]);
  });

  it("closing a member hides the tasks; the choice is kept per member", () => {
    const view = toggleBoardGroup(INITIAL_BOARD_VIEW, boardMemberKey("a"), false);
    expect(sketch(boardMemberRows(tree, view, MEMBERS))).toEqual(["▸ 待派 0/2 (2)", "▾ b 0/1 (1)", "  · T5 blocked [登录改造 › 后端]", "▸ a 1/3 (2)", "idle c,d"]);
  });

  it("many members: groups start closed", () => {
    const ids = Array.from({ length: BOARD_MEMBERS_OPEN_MAX + 1 }, (_, index) => `m${index}`);
    const rows = boardMemberRows(buildBoardTree(ids.map((id, index) => task(`T${index + 1}`, undefined, { status: "assigned", assignee: id }))), INITIAL_BOARD_VIEW, ids);
    expect(rows).toHaveLength(ids.length);
    expect(rows.every((row) => row.kind === "member" && !row.open)).toBe(true);
  });

  it("one member with more tasks than a page, and more members than a page: one page each, then one more", () => {
    const busy = Array.from({ length: BOARD_CHILD_PAGE + 20 }, (_, index) => task(`T${index + 1}`, undefined, { status: "assigned", assignee: "a" }));
    const first = boardMemberRows(buildBoardTree(busy), INITIAL_BOARD_VIEW, ["a"]);
    expect(first).toHaveLength(1 + BOARD_CHILD_PAGE + 1);
    expect(first.at(-1)).toEqual({ kind: "more", parent: boardMemberKey("a"), limit: BOARD_CHILD_PAGE });
    expect(boardMemberRows(buildBoardTree(busy), showMoreBoardRows(INITIAL_BOARD_VIEW, boardMemberKey("a")), ["a"])).toHaveLength(1 + busy.length);

    const crowd = Array.from({ length: BOARD_CHILD_PAGE + 5 }, (_, index) => task(`T${index + 1}`, undefined, { status: "assigned", assignee: `m${index}` }));
    const crowdTree = buildBoardTree(crowd);
    const paged = boardMemberRows(crowdTree, INITIAL_BOARD_VIEW, []);
    expect(paged).toHaveLength(BOARD_CHILD_PAGE + 1);
    expect(paged.at(-1)).toEqual({ kind: "more", parent: BOARD_MEMBERS, limit: BOARD_CHILD_PAGE });
    expect(boardMemberRows(crowdTree, showMoreBoardRows(INITIAL_BOARD_VIEW, BOARD_MEMBERS), [])).toHaveLength(crowd.length);
  });
});
