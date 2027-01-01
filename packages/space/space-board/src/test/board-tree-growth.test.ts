import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BoardActor, BoardPlanNode } from "@actspace/shared";
import { createBoardService, type BoardManager } from "../service.js";

/**
 * 看板变大十倍，常用操作碰到的任务数不变。只计数（`TaskIndex.work`），不计时。
 * 两块看板同一个形状：10 个根分组，每个下面若干小组，每个小组 10 条叶子；小的 500 条叶子，大的 4500 条。
 */
const SPACE = "spc_a";
const lead: BoardActor = { kind: "coordinator" };
const alice: BoardActor = { kind: "worker", agentId: "agt_alice" };
const ROOTS = 10;
const LEAVES = 10;
/** 一个小组连同叶子 11 条，一次 `planTasks` 最多 200 条。 */
const GROUPS_PER_CALL = 18;

const directories: string[] = [];
const services: BoardManager[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.dispose();
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function build(groupsPerRoot: number): Promise<{ board: BoardManager; leaves: number }> {
  const dir = await mkdtemp(join(tmpdir(), "space-board-growth-"));
  directories.push(dir);
  const board = createBoardService({ dataRoot: dir });
  services.push(board);
  await board.planTasks(SPACE, lead, { tasks: Array.from({ length: ROOTS }, (_, index) => ({ title: `root ${index}` })) });
  const group = (name: string): BoardPlanNode => ({
    title: name,
    children: Array.from({ length: LEAVES }, (_, index) => ({ title: `${name} leaf ${index}` })),
  });
  for (let rootIndex = 1; rootIndex <= ROOTS; rootIndex += 1)
    for (let done = 0; done < groupsPerRoot; done += GROUPS_PER_CALL)
      await board.planTasks(SPACE, lead, {
        parent: `T${rootIndex}`,
        tasks: Array.from({ length: Math.min(GROUPS_PER_CALL, groupsPerRoot - done) }, (_, index) =>
          group(`g${rootIndex}.${done + index}`),
        ),
      });
  return { board, leaves: ROOTS * groupsPerRoot * LEAVES };
}

/** 一串常用操作各碰了多少条任务。T11 是 T1 下面的第一个小组，T12、T13 是它的前两条叶子，两块看板上一样。 */
async function measure(board: BoardManager): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const count = async (name: string, run: () => Promise<unknown>) => {
    const before = board.indexWork(SPACE);
    await run();
    counts[name] = board.indexWork(SPACE) - before;
  };
  await count("assign a planned task", () => board.assignTask(SPACE, lead, "T12", alice.agentId));
  await count("assign another", () => board.assignTask(SPACE, lead, "T13", alice.agentId));
  await count("worker starts a task", () => board.updateTask(SPACE, alice, "T12", { status: "in-progress" }));
  await count("worker finishes a task", () => board.updateTask(SPACE, alice, "T12", { status: "done" }));
  await count("a member's unfinished work", () => board.openWorkOf(SPACE, alice.agentId));
  await count("top level", () => board.query(SPACE, { kind: "children" }));
  await count("one group's tasks", () => board.query(SPACE, { kind: "children", under: "T11" }));
  await count("one task with its path", () => board.query(SPACE, { kind: "task", taskId: "T13" }));
  await count("a member's tasks by status", () =>
    board.query(SPACE, { kind: "search", assignee: alice.agentId, status: "assigned" }),
  );
  await count("plan three more under a group", () =>
    board.planTasks(SPACE, lead, { parent: "T11", tasks: [{ title: "x" }, { title: "y" }, { title: "z" }] }),
  );
  await count("take a task back", () => board.updateTask(SPACE, lead, "T13", { status: "planned" }));
  await count("cancel a group", () => board.updateTask(SPACE, lead, "T11", { status: "cancelled" }));
  return counts;
}

describe("board work does not grow with the number of tasks", () => {
  it("common operations touch the same number of tasks on 500 and on 4500", async () => {
    const small = await build(5);
    const large = await build(45);
    expect([small.leaves, large.leaves]).toEqual([500, 4500]);
    expect((await large.board.query(SPACE, { kind: "children" })).summary.total).toBe(4500);
    const onSmall = await measure(small.board);
    const onLarge = await measure(large.board);
    expect(onLarge).toEqual(onSmall);
    // The counter is live: every operation above touched something.
    expect(Object.values(onSmall).every((value) => value > 0)).toBe(true);
    // And each stays within the part of the tree it is about: at most one group's tasks plus the levels above.
    expect(Math.max(...Object.values(onSmall))).toBeLessThanOrEqual(40);
  }, 60_000);

  it("a search over every task is the one read that does grow, and says so in numbers", async () => {
    const small = await build(5);
    const large = await build(45);
    const scan = async (board: BoardManager) => {
      const before = board.indexWork(SPACE);
      await board.query(SPACE, { kind: "search", status: "blocked" });
      return board.indexWork(SPACE) - before;
    };
    expect(await scan(small.board)).toBe(500 + ROOTS + ROOTS * 5);
    expect(await scan(large.board)).toBe(4500 + ROOTS + ROOTS * 45);
  }, 60_000);
});
