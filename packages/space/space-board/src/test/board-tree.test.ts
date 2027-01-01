import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppendOnlyJsonl } from "@actspace/append-store";
import {
  BOARD_MAX_DEPTH,
  BOARD_OPEN_TASK_STATUSES,
  BOARD_PLAN_MAX_TASKS,
  BoardPermissionError,
  EMPTY_BOARD_ROLLUP,
  SpaceServiceError,
  buildBoardTree,
  type BoardActor,
  type BoardChange,
  type BoardPlanNode,
  type BoardTaskStatus,
} from "@actspace/shared";
import { createBoardService, type BoardManager, type BoardRecord } from "../service.js";

const SPACE = "spc_a";
const lead: BoardActor = { kind: "coordinator" };
const alice: BoardActor = { kind: "worker", agentId: "agt_alice" };
const bob: BoardActor = { kind: "worker", agentId: "agt_bob" };

const directories: string[] = [];
const services: BoardManager[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.dispose();
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "space-board-tree-"));
  directories.push(dir);
  return dir;
}
function open(dataRoot: string, now?: () => Date): BoardManager {
  const service = createBoardService({ dataRoot, ...(now ? { now } : {}) });
  services.push(service);
  return service;
}
async function rejection(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("Expected the call to be rejected.");
}
const boardFile = (dataRoot: string) => join(dataRoot, "spaces", SPACE, "board.jsonl");
const rows = async (dataRoot: string) =>
  (await readFile(boardFile(dataRoot), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { seq: number; record: BoardRecord });

/**
 * T1 登录改造
 * ├─ T2 后端 ── T3 接口 · T4 令牌
 * └─ T5 前端 ── T6 登录页
 * T7 发布
 */
const PLAN: BoardPlanNode[] = [
  {
    title: "登录改造",
    children: [
      { title: "后端", children: [{ title: "接口", detail: "POST /login" }, { title: "令牌" }] },
      { title: "前端", children: [{ title: "登录页" }] },
    ],
  },
  { title: "发布" },
];

describe("planning a tree", () => {
  it("writes the whole batch as one row: ids go top-down, everything is planned and nobody is assigned", async () => {
    const dataRoot = await root();
    const board = open(dataRoot);
    const changes: BoardChange[] = [];
    board.observe(SPACE, (change) => changes.push(change));
    const result = await board.planTasks(SPACE, lead, { tasks: PLAN });
    expect(result).toEqual({
      count: 7,
      tasks: [
        {
          id: "T1",
          title: "登录改造",
          children: [
            { id: "T2", title: "后端", children: [{ id: "T3", title: "接口" }, { id: "T4", title: "令牌" }] },
            { id: "T5", title: "前端", children: [{ id: "T6", title: "登录页" }] },
          ],
        },
        { id: "T7", title: "发布" },
      ],
    });
    const { tasks } = await board.read(SPACE);
    expect(tasks.map((task) => [task.id, task.parent, task.status, task.assignee, task.planSeq])).toEqual([
      ["T1", undefined, "planned", undefined, 1],
      ["T2", "T1", "planned", undefined, 1],
      ["T3", "T2", "planned", undefined, 1],
      ["T4", "T2", "planned", undefined, 1],
      ["T5", "T1", "planned", undefined, 1],
      ["T6", "T5", "planned", undefined, 1],
      ["T7", undefined, "planned", undefined, 1],
    ]);
    expect(tasks[2]!.detail).toBe("POST /login");
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ type: "tasks-planned", seq: 1, by: lead });
    const written = await rows(dataRoot);
    expect(written).toHaveLength(1);
    // Fields computed at replay are not stored.
    expect(JSON.stringify(written[0]!.record)).not.toContain("planSeq");
  });

  it("adds under a group or a planned task, which then becomes a group", async () => {
    const board = open(await root());
    await board.planTasks(SPACE, lead, { tasks: PLAN });
    const more = await board.planTasks(SPACE, lead, { parent: "T7", tasks: [{ title: "灰度" }, { title: "全量" }] });
    expect(more).toMatchObject({ parent: "T7", count: 2, tasks: [{ id: "T8" }, { id: "T9" }] });
    const view = (await board.query(SPACE, { kind: "task", taskId: "T7" })).tasks[0]!;
    expect(view).toMatchObject({ status: "planned", children: 2, rollup: { planned: 2, total: 2 } });
    const task = await board.addTask(SPACE, lead, { title: "补测试", detail: "", assignee: alice.agentId, parent: "T2" });
    expect(task).toMatchObject({ id: "T10", parent: "T2", status: "assigned" });
  });

  it("only the coordinator plans; a Worker is told what to do instead", async () => {
    const board = open(await root());
    const error = await rejection(board.planTasks(SPACE, alice, { tasks: [{ title: "x" }] }));
    expect(error).toBeInstanceOf(BoardPermissionError);
    expect(error).toMatchObject({ action: "plan-tasks" });
    expect(error.message).toContain("message_agents");
  });

  it("refuses a parent that is handed out, done, cancelled or missing, and says why", async () => {
    const board = open(await root());
    await board.planTasks(SPACE, lead, { tasks: PLAN });
    await board.assignTask(SPACE, lead, "T3", alice.agentId);
    const assigned = await rejection(board.planTasks(SPACE, lead, { parent: "T3", tasks: [{ title: "x" }] }));
    expect(assigned).toMatchObject({ code: "CONFLICT" });
    expect(assigned.message).toContain("planned");
    await board.updateTask(SPACE, alice, "T3", { status: "done" });
    expect((await rejection(board.planTasks(SPACE, lead, { parent: "T3", tasks: [{ title: "x" }] }))).message).toContain(
      "已经做完",
    );
    await board.updateTask(SPACE, lead, "T5", { status: "cancelled" });
    for (const parent of ["T5", "T6"])
      expect((await rejection(board.planTasks(SPACE, lead, { parent, tasks: [{ title: "x" }] }))).message).toContain(
        "已经取消",
      );
    expect(await rejection(board.planTasks(SPACE, lead, { parent: "T99", tasks: [{ title: "x" }] }))).toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("limits a batch to 200 tasks and the tree to 6 levels; a refused batch writes nothing", async () => {
    const dataRoot = await root();
    const board = open(dataRoot);
    const many = Array.from({ length: BOARD_PLAN_MAX_TASKS + 1 }, (_, index) => ({ title: `t${index}` }));
    expect((await rejection(board.planTasks(SPACE, lead, { tasks: many }))).message).toContain("200");
    const chain = (levels: number): BoardPlanNode =>
      levels === 1 ? { title: "leaf" } : { title: `level ${levels}`, children: [chain(levels - 1)] };
    expect((await rejection(board.planTasks(SPACE, lead, { tasks: [chain(BOARD_MAX_DEPTH + 1)] }))).message).toContain(
      "最多 6 层",
    );
    await board.planTasks(SPACE, lead, { tasks: [chain(BOARD_MAX_DEPTH)] });
    // T6 is on level 6: nothing fits below it.
    expect(await rejection(board.planTasks(SPACE, lead, { parent: "T6", tasks: [{ title: "x" }] }))).toMatchObject({
      code: "INVALID_ARGUMENT",
    });
    expect(await rejection(board.planTasks(SPACE, lead, { tasks: [] }))).toMatchObject({ code: "INVALID_ARGUMENT" });
    const stray = { title: "x", assignee: "agt_alice" } as unknown as BoardPlanNode;
    expect((await rejection(board.planTasks(SPACE, lead, { tasks: [{ title: "ok" }, stray] }))).message).toContain(
      "assign_task",
    );
    expect((await board.read(SPACE)).tasks).toHaveLength(BOARD_MAX_DEPTH);
    expect(await rows(dataRoot)).toHaveLength(1);
  });
});

describe("handing out planned tasks", () => {
  it("assigns a planned task, records when, and moves it to someone else on request", async () => {
    let clock = Date.parse("2026-12-06T08:00:00.000Z");
    const board = open(await root(), () => new Date(clock));
    await board.planTasks(SPACE, lead, { tasks: PLAN });
    clock += 60_000;
    const first = await board.assignTask(SPACE, lead, "T3", alice.agentId);
    expect(first.previous).toMatchObject({ status: "planned" });
    expect(first.previous.assignee).toBeUndefined();
    expect(first.task).toMatchObject({
      status: "assigned",
      assignee: "agt_alice",
      assignedAt: "2026-12-06T08:01:00.000Z",
      createdAt: "2026-12-06T08:00:00.000Z",
    });
    await board.updateTask(SPACE, alice, "T3", { status: "in-progress" });
    clock += 60_000;
    const second = await board.assignTask(SPACE, lead, "T3", bob.agentId);
    expect(second.previous).toMatchObject({ status: "in-progress", assignee: "agt_alice" });
    expect(second.task).toMatchObject({ status: "assigned", assignee: "agt_bob", assignedAt: "2026-12-06T08:02:00.000Z" });
    expect((await board.openWorkOf(SPACE, alice.agentId)).tasks).toEqual([]);
    // The same assignee again is not a change.
    const version = (await board.read(SPACE)).version;
    expect((await board.assignTask(SPACE, lead, "T3", bob.agentId)).task).toBe(second.task);
    expect((await board.read(SPACE)).version).toBe(version);
  });

  it("refuses groups, finished tasks, unknown tasks and Workers", async () => {
    const board = open(await root());
    await board.planTasks(SPACE, lead, { tasks: PLAN });
    expect((await rejection(board.assignTask(SPACE, lead, "T2", alice.agentId))).message).toContain("下面有子任务");
    await board.assignTask(SPACE, lead, "T7", alice.agentId);
    await board.updateTask(SPACE, alice, "T7", { status: "done" });
    expect((await rejection(board.assignTask(SPACE, lead, "T7", bob.agentId))).message).toContain("planned");
    expect(await rejection(board.assignTask(SPACE, lead, "T99", bob.agentId))).toMatchObject({ code: "NOT_FOUND" });
    expect(await rejection(board.assignTask(SPACE, alice, "T3", alice.agentId))).toMatchObject({
      code: "BOARD_PERMISSION_DENIED",
      action: "assign-task",
    });
  });

  it("the coordinator takes a task back with status planned; a Worker cannot", async () => {
    const board = open(await root());
    await board.planTasks(SPACE, lead, { tasks: PLAN });
    await board.assignTask(SPACE, lead, "T3", alice.agentId);
    expect((await rejection(board.updateTask(SPACE, alice, "T3", { status: "planned" }))).message).toContain("blocked");
    const back = await board.updateTask(SPACE, lead, "T3", { status: "planned" });
    expect(back.status).toBe("planned");
    expect(back.assignee).toBeUndefined();
    expect(back.assignedAt).toBeUndefined();
    expect((await board.openWorkOf(SPACE, alice.agentId)).tasks).toEqual([]);
    // Nobody holds it now, so it cannot be in a working state and no Worker may touch it.
    expect((await rejection(board.updateTask(SPACE, lead, "T3", { status: "in-progress" }))).message).toContain(
      "assign_task",
    );
    expect((await rejection(board.updateTask(SPACE, alice, "T3", { status: "done" }))).message).toContain("还没有派给任何人");
    // `assignee: null` means the same; giving it back restores the state before a failed delivery.
    await board.assignTask(SPACE, lead, "T3", alice.agentId);
    expect(await board.updateTask(SPACE, lead, "T3", { assignee: null })).toMatchObject({ status: "planned" });
    expect(await board.updateTask(SPACE, lead, "T3", { assignee: bob.agentId, status: "blocked" })).toMatchObject({
      status: "blocked",
      assignee: "agt_bob",
    });
  });
});

describe("groups", () => {
  it("derive status and progress from their leaves as those change", async () => {
    const board = open(await root());
    await board.planTasks(SPACE, lead, { tasks: PLAN });
    const status = async (id: string) => (await board.query(SPACE, { kind: "task", taskId: id })).tasks[0]!;
    expect(await status("T1")).toMatchObject({ status: "planned", rollup: { planned: 3, total: 3 } });
    await board.assignTask(SPACE, lead, "T3", alice.agentId);
    expect((await status("T2")).status).toBe("assigned");
    await board.updateTask(SPACE, alice, "T3", { status: "in-progress" });
    expect((await status("T1")).status).toBe("in-progress");
    await board.updateTask(SPACE, alice, "T3", { status: "blocked", note: "等接口" });
    expect((await status("T2")).status).toBe("blocked");
    await board.updateTask(SPACE, alice, "T3", { status: "done" });
    expect(await status("T2")).toMatchObject({ status: "planned", rollup: { done: 1, planned: 1, total: 2 } });
    await board.updateTask(SPACE, lead, "T4", { status: "cancelled" });
    expect(await status("T2")).toMatchObject({ status: "done", rollup: { done: 1, total: 1 } });
    expect((await board.query(SPACE, { kind: "children" })).summary).toEqual({
      ...EMPTY_BOARD_ROLLUP,
      done: 1,
      planned: 2,
      total: 3,
    });
  });

  it("cannot be given a status or an assignee directly", async () => {
    const board = open(await root());
    await board.planTasks(SPACE, lead, { tasks: PLAN });
    expect((await rejection(board.updateTask(SPACE, lead, "T2", { status: "done" }))).message).toContain("算出来");
    expect((await rejection(board.updateTask(SPACE, lead, "T2", { assignee: alice.agentId }))).message).toContain(
      "下面有子任务",
    );
    expect(await board.updateTask(SPACE, lead, "T2", { title: "服务端" })).toMatchObject({ title: "服务端" });
  });

  it("cancelling a group cancels what is unfinished below it in one row and leaves finished work alone", async () => {
    const dataRoot = await root();
    const board = open(dataRoot);
    await board.planTasks(SPACE, lead, { tasks: PLAN });
    await board.assignTask(SPACE, lead, "T3", alice.agentId);
    await board.updateTask(SPACE, alice, "T3", { status: "done" });
    await board.assignTask(SPACE, lead, "T6", bob.agentId);
    const changes: BoardChange[] = [];
    board.observe(SPACE, (change) => changes.push(change));
    const cancelled = await board.updateTask(SPACE, lead, "T1", { status: "cancelled", note: "不做了" });
    expect(cancelled).toMatchObject({ status: "cancelled", note: "不做了" });
    expect(changes).toEqual([
      expect.objectContaining({ type: "tasks-cancelled", taskId: "T1", taskIds: ["T1", "T2", "T4", "T5", "T6"], note: "不做了" }),
    ]);
    const byId = new Map((await board.read(SPACE)).tasks.map((task) => [task.id, task]));
    expect(["T1", "T2", "T3", "T4", "T5", "T6", "T7"].map((id) => byId.get(id)!.status)).toEqual([
      "cancelled",
      "cancelled",
      "done",
      "cancelled",
      "cancelled",
      "cancelled",
      "planned",
    ]);
    expect(byId.get("T2")!.note).toBeUndefined();
    expect((await board.openWorkOf(SPACE, bob.agentId)).tasks).toEqual([]);
    expect((await board.query(SPACE, { kind: "children" })).summary).toEqual({ ...EMPTY_BOARD_ROLLUP, planned: 1, total: 1 });
    expect((await rows(dataRoot)).at(-1)!.record.type).toBe("tasks-cancelled");
    await board.planTasks(SPACE, lead, { parent: "T7", tasks: [{ title: "灰度" }] });
    const mixed = await rejection(board.updateTask(SPACE, lead, "T7", { status: "cancelled", title: "不发了" }));
    expect(mixed).toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(mixed.message).toContain("只能带 note");
  });

  it("a task under a cancelled group comes back only after the group does", async () => {
    const board = open(await root());
    await board.planTasks(SPACE, lead, { tasks: PLAN });
    await board.updateTask(SPACE, lead, "T1", { status: "cancelled" });
    expect((await rejection(board.updateTask(SPACE, lead, "T3", { status: "planned" }))).message).toContain("上级已经取消");
    await board.updateTask(SPACE, lead, "T1", { status: "planned" });
    await board.updateTask(SPACE, lead, "T2", { status: "planned" });
    expect(await board.updateTask(SPACE, lead, "T3", { status: "planned" })).toMatchObject({ status: "planned" });
    expect((await board.query(SPACE, { kind: "task", taskId: "T1" })).tasks[0]).toMatchObject({
      status: "planned",
      rollup: { planned: 1, total: 1 },
    });
  });

  it("moves a task with everything below it, within the depth limit and never into itself", async () => {
    const board = open(await root());
    await board.planTasks(SPACE, lead, { tasks: PLAN });
    expect((await rejection(board.updateTask(SPACE, lead, "T1", { parent: "T4" }))).message).toContain("它自己下面");
    const moved = await board.updateTask(SPACE, lead, "T5", { parent: "T7" });
    expect(moved.parent).toBe("T7");
    const top = await board.query(SPACE, { kind: "children", depth: 2 });
    expect(top.tasks.map((view) => `${view.depth}:${view.task.id}`)).toEqual(["1:T1", "2:T2", "1:T7", "2:T5"]);
    expect((await board.query(SPACE, { kind: "task", taskId: "T1" })).tasks[0]!.rollup).toMatchObject({ total: 2 });
    expect((await board.query(SPACE, { kind: "task", taskId: "T7" })).tasks[0]!.rollup).toMatchObject({ total: 1 });
    const out = await board.updateTask(SPACE, lead, "T5", { parent: null });
    expect(out.parent).toBeUndefined();
    expect((await board.query(SPACE, { kind: "task", taskId: "T7" })).tasks[0]).toMatchObject({ status: "planned", children: 0 });
    const chain = (levels: number): BoardPlanNode =>
      levels === 1 ? { title: "leaf" } : { title: `level ${levels}`, children: [chain(levels - 1)] };
    const deep = await board.planTasks(SPACE, lead, { tasks: [chain(5)] });
    const bottom = `T${8 + 4}`;
    expect(deep.tasks[0]!.id).toBe("T8");
    // T5 has two levels; under the fifth level it would reach level 7.
    expect((await rejection(board.updateTask(SPACE, lead, "T5", { parent: bottom }))).message).toContain("最多 6 层");
  });
});

describe("reading part of the board", () => {
  async function seeded() {
    const board = open(await root());
    await board.planTasks(SPACE, lead, { tasks: PLAN });
    await board.assignTask(SPACE, lead, "T3", alice.agentId);
    await board.updateTask(SPACE, alice, "T3", { status: "done" });
    await board.assignTask(SPACE, lead, "T4", alice.agentId);
    await board.assignTask(SPACE, lead, "T6", bob.agentId);
    await board.updateTask(SPACE, bob, "T6", { status: "blocked" });
    return board;
  }

  it("by default gives the top level and the whole-board counts, not the whole tree", async () => {
    const board = await seeded();
    const top = await board.query(SPACE, { kind: "children" });
    expect(top.tasks.map((view) => [view.task.id, view.status, view.children, view.depth])).toEqual([
      ["T1", "blocked", 2, 1],
      ["T7", "planned", 0, 1],
    ]);
    expect(top.summary).toEqual({ ...EMPTY_BOARD_ROLLUP, done: 1, assigned: 1, blocked: 1, planned: 1, total: 4 });
    expect(top.version).toBe((await board.read(SPACE)).version);
    expect(top.nextCursor).toBeUndefined();
  });

  it("goes down from a task up to three levels, unfinished first", async () => {
    const board = await seeded();
    const below = await board.query(SPACE, { kind: "children", under: "T1", depth: 2 });
    expect(below.tasks.map((view) => `${view.depth}:${view.task.id}:${view.status}`)).toEqual([
      "1:T2:assigned",
      "2:T4:assigned",
      "2:T3:done",
      "1:T5:blocked",
      "2:T6:blocked",
    ]);
    expect(await rejection(board.query(SPACE, { kind: "children", depth: 4 }))).toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(await rejection(board.query(SPACE, { kind: "children", under: "T99" }))).toMatchObject({ code: "NOT_FOUND" });
  });

  it("pages with limit and cursor", async () => {
    const board = open(await root());
    await board.planTasks(SPACE, lead, { tasks: Array.from({ length: 7 }, (_, index) => ({ title: `t${index + 1}` })) });
    const first = await board.query(SPACE, { kind: "children", limit: 3 });
    expect(first.tasks.map((view) => view.task.id)).toEqual(["T1", "T2", "T3"]);
    expect(first.nextCursor).toBe("3");
    const second = await board.query(SPACE, { kind: "children", limit: 3, cursor: first.nextCursor });
    expect(second.tasks.map((view) => view.task.id)).toEqual(["T4", "T5", "T6"]);
    const last = await board.query(SPACE, { kind: "children", limit: 3, cursor: second.nextCursor });
    expect(last.tasks.map((view) => view.task.id)).toEqual(["T7"]);
    expect(last.nextCursor).toBeUndefined();
    expect(await rejection(board.query(SPACE, { kind: "children", limit: 0 }))).toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(await rejection(board.query(SPACE, { kind: "children", cursor: "x" }))).toMatchObject({
      code: "INVALID_ARGUMENT",
    });
  });

  it("gives one task with the path down to it", async () => {
    const board = await seeded();
    const view = (await board.query(SPACE, { kind: "task", taskId: "T4" })).tasks[0]!;
    expect(view.path).toEqual([
      { id: "T1", title: "登录改造" },
      { id: "T2", title: "后端" },
    ]);
    expect(view.task.title).toBe("令牌");
    expect(await rejection(board.query(SPACE, { kind: "task", taskId: "T99" }))).toMatchObject({ code: "NOT_FOUND" });
  });

  it("finds tasks by status or by assignee across the tree; groups are not matched by status", async () => {
    const board = await seeded();
    const ids = async (query: { status?: BoardTaskStatus; assignee?: string }) =>
      (await board.query(SPACE, { kind: "search", ...query })).tasks.map((view) => view.task.id);
    expect(await ids({ status: "planned" })).toEqual(["T7"]);
    expect(await ids({ status: "blocked" })).toEqual(["T6"]);
    expect(await ids({ assignee: alice.agentId })).toEqual(["T3", "T4"]);
    expect(await ids({ assignee: alice.agentId, status: "assigned" })).toEqual(["T4"]);
    expect(await ids({ assignee: alice.agentId, status: "done" })).toEqual(["T3"]);
    const found = await board.query(SPACE, { kind: "search", status: "blocked" });
    expect(found.tasks[0]!.path!.map((ref) => ref.id)).toEqual(["T1", "T5"]);
    expect(
      await rejection(board.query(SPACE, { kind: "search", status: "nope" as unknown as BoardTaskStatus })),
    ).toMatchObject({ code: "INVALID_ARGUMENT" });
  });

  it("a member's unfinished work comes with the progress of the groups it sits in", async () => {
    const board = await seeded();
    expect(await board.openWorkOf(SPACE, alice.agentId)).toEqual({
      tasks: [expect.objectContaining({ id: "T4" })],
      groups: [{ id: "T2", title: "后端", done: 1, total: 2, planned: 0 }],
      lastDone: expect.objectContaining({ id: "T3" }),
    });
    await board.planTasks(SPACE, lead, { parent: "T5", tasks: [{ title: "注册页" }] });
    expect((await board.openWorkOf(SPACE, bob.agentId)).groups).toEqual([
      { id: "T5", title: "前端", done: 0, total: 2, planned: 1 },
    ]);
  });

  it("the task a member finished last keeps its group in view after nothing of theirs is open, also after a restart", async () => {
    const dataRoot = await root();
    const board = open(dataRoot);
    await board.planTasks(SPACE, lead, { tasks: PLAN });
    await board.assignTask(SPACE, lead, "T3", alice.agentId);
    await board.assignTask(SPACE, lead, "T6", alice.agentId);
    expect((await board.openWorkOf(SPACE, alice.agentId)).lastDone).toBeUndefined();
    await board.updateTask(SPACE, alice, "T3", { status: "done" });
    await board.updateTask(SPACE, alice, "T6", { status: "done" });
    const work = { tasks: [], groups: [{ id: "T5", title: "前端", done: 1, total: 1, planned: 0 }], lastDone: expect.objectContaining({ id: "T6" }) };
    expect(await board.openWorkOf(SPACE, alice.agentId)).toEqual(work);
    await board.dispose();
    const again = open(dataRoot);
    expect(await again.openWorkOf(SPACE, alice.agentId)).toEqual(work);
    // Reopened, handed to someone else or cancelled: it is no longer "the one they finished", and no earlier one is dug up.
    await again.updateTask(SPACE, lead, "T6", { status: "in-progress" });
    expect((await again.openWorkOf(SPACE, alice.agentId)).lastDone).toBeUndefined();
    await again.updateTask(SPACE, alice, "T6", { status: "done" });
    await again.updateTask(SPACE, lead, "T6", { status: "planned" });
    expect(await again.openWorkOf(SPACE, alice.agentId)).toEqual({ tasks: [], groups: [] });
  });
});

describe("board files written before the tree", () => {
  it("replays rows that carry the whole task, leaves the file as it was, and continues with short rows", async () => {
    const dataRoot = await root();
    const at = "2026-12-06T08:00:00.000Z";
    const later = "2026-12-06T08:30:00.000Z";
    const old = { id: "T1", title: "老任务", detail: "d", assignee: "agt_alice", status: "assigned", createdAt: at, updatedAt: at } as const;
    const log = new AppendOnlyJsonl<BoardRecord>({ root: join(dataRoot, "spaces", SPACE), fileName: "board.jsonl" });
    await log.open();
    await log.append({ type: "task-added", task: old, at, by: lead });
    await log.append({
      type: "task-updated",
      taskId: "T1",
      patch: { status: "done", note: "好了" },
      task: { ...old, status: "done", note: "好了", updatedAt: later },
      at: later,
      by: alice,
    });
    await log.close();
    const before = await readFile(boardFile(dataRoot), "utf8");

    const board = open(dataRoot);
    const snapshot = await board.read(SPACE);
    expect(snapshot.tasks).toEqual([{ ...old, status: "done", note: "好了", updatedAt: later, doneAt: later }]);
    expect(await readFile(boardFile(dataRoot), "utf8")).toBe(before);
    expect((await board.query(SPACE, { kind: "children" })).summary).toMatchObject({ done: 1, total: 1 });

    await board.updateTask(SPACE, lead, "T1", { status: "in-progress" });
    const written = await rows(dataRoot);
    expect(written.at(-1)!.record).toMatchObject({ type: "task-updated", taskId: "T1", patch: { status: "in-progress" } });
    expect(written.at(-1)!.record).not.toHaveProperty("task");
    expect((await readFile(boardFile(dataRoot), "utf8")).startsWith(before)).toBe(true);
    const after = await board.read(SPACE);
    await board.dispose();
    expect(await open(dataRoot).read(SPACE)).toEqual(after);
  });
});

/** 固定种子的随机数，失败时能原样重放。 */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

describe("the incremental index against a from-scratch rebuild", () => {
  async function assertSame(board: BoardManager): Promise<void> {
    const { tasks } = await board.read(SPACE);
    const tree = buildBoardTree(tasks);
    expect((await board.query(SPACE, { kind: "children" })).summary).toEqual(tree.summary);
    for (const task of tasks) {
      const view = (await board.query(SPACE, { kind: "task", taskId: task.id })).tasks[0]!;
      expect([task.id, view.status]).toEqual([task.id, tree.statusOf(task.id)]);
      expect([task.id, view.rollup]).toEqual([task.id, tree.rollupOf(task.id)]);
      expect([task.id, view.children]).toEqual([task.id, tree.childrenOf(task.id).length]);
      expect(view.path!.map((ref) => ref.id)).toEqual(tree.pathOf(task.id).map((item) => item.id));
    }
    for (const agent of [alice, bob]) {
      const open = tree.tasksOf(agent.agentId).filter((task) => BOARD_OPEN_TASK_STATUSES.includes(task.status));
      expect((await board.openWorkOf(SPACE, agent.agentId)).tasks).toEqual(open);
    }
    const roots = (await board.query(SPACE, { kind: "children", limit: 200 })).tasks.map((view) => view.task.id);
    expect([...roots].sort()).toEqual(tree.roots.map((task) => task.id).sort());
  }

  it.each([1, 7, 2027])("stays equal through 400 random changes and a restart (seed %i)", async (seed) => {
    const dataRoot = await root();
    const next = random(seed);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
    let board = open(dataRoot);
    await board.planTasks(SPACE, lead, { tasks: PLAN });
    const statuses: BoardTaskStatus[] = ["planned", "assigned", "in-progress", "blocked", "done", "cancelled"];
    let refused = 0;
    for (let step = 0; step < 400; step += 1) {
      const ids = (await board.read(SPACE)).tasks.map((task) => task.id);
      const id = pick(ids);
      const agent = pick([alice, bob]);
      const roll = next();
      try {
        if (roll < 0.15)
          await board.planTasks(SPACE, lead, {
            ...(next() < 0.8 ? { parent: id } : {}),
            tasks: [{ title: `p${step}`, ...(next() < 0.5 ? { children: [{ title: `c${step}` }, { title: `d${step}` }] } : {}) }],
          });
        else if (roll < 0.25)
          await board.addTask(SPACE, lead, { title: `a${step}`, detail: "", assignee: agent.agentId, ...(next() < 0.7 ? { parent: id } : {}) });
        else if (roll < 0.5) await board.assignTask(SPACE, lead, id, agent.agentId);
        else if (roll < 0.75) await board.updateTask(SPACE, agent, id, { status: pick(statuses) });
        else if (roll < 0.9) await board.updateTask(SPACE, lead, id, { status: pick(statuses) });
        else await board.updateTask(SPACE, lead, id, { parent: next() < 0.2 ? null : pick(ids) });
      } catch (error) {
        if (!(error instanceof SpaceServiceError)) throw error;
        refused += 1;
      }
      if (step % 50 === 49) await assertSame(board);
    }
    // Both kinds of outcome were exercised.
    expect(refused).toBeGreaterThan(20);
    expect(refused).toBeLessThan(380);
    const before = await board.read(SPACE);
    await board.dispose();
    board = open(dataRoot);
    expect(await board.read(SPACE)).toEqual(before);
    await assertSame(board);
  });
});
