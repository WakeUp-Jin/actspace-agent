import { describe, expect, it } from "vitest";
import { SpaceServiceError } from "@actspace/shared";
import { DRAFTS, workerRoleTextForCommands } from "../texts.js";
import { headers, output, setup } from "./helpers.js";

const members = [
  { agentId: "agt_worker", name: "Coder", description: "codes", local: true },
  { agentId: "agt_other", name: "Tester", description: "tests", local: true },
];

/**
 * T1 登录改造
 * ├─ T2 后端 ── T3 接口 · T4 令牌
 * └─ T5 前端
 * T6 发布
 */
const PLAN = [
  {
    title: "登录改造",
    children: [
      { title: "后端", children: [{ title: "接口", detail: "POST /login" }, { title: "令牌", detail: "刷新令牌" }] },
      { title: "前端", detail: "等接口定了再拆" },
    ],
  },
  { title: "发布" },
];
async function planned() {
  const f = setup(headers, { members });
  const result = await f.call("board_plan", { tasks: PLAN }, "lead");
  return { f, result };
}

describe("board_plan", () => {
  it("records the tree as planned tasks, returns it with ids, and tells nobody", async () => {
    const { f, result } = await planned();
    expect(result.status).toBe("completed");
    expect(output(result)).toEqual({
      count: 6,
      tasks: [
        {
          id: "T1",
          title: "登录改造",
          children: [
            { id: "T2", title: "后端", children: [{ id: "T3", title: "接口" }, { id: "T4", title: "令牌" }] },
            { id: "T5", title: "前端" },
          ],
        },
        { id: "T6", title: "发布" },
      ],
    });
    // 对话里的一行「计划了 6 条任务」读这个数。
    expect(result.detail).toEqual([{ label: "result", value: { count: 6 } }]);
    expect(f.board.tasks.every((task) => task.status === "planned" && task.assignee === undefined)).toBe(true);
    expect(f.spaces.deliver).not.toHaveBeenCalled();
    const more = await f.call("board_plan", { parent: "T5", tasks: [{ title: "登录页" }] }, "lead");
    expect(output(more)).toMatchObject({ parent: "T5", count: 1, tasks: [{ id: "T7" }] });
    expect(more.detail).toEqual([{ label: "result", value: { count: 1, parent: "T5" } }]);
    await f.dispose();
  });

  it("is for the coordinator only and passes the board's refusals on", async () => {
    const { f } = await planned();
    const worker = await f.call("board_plan", { tasks: [{ title: "x" }] }, "member");
    expect(worker).toMatchObject({ status: "failed", failure: { code: "BOARD_PERMISSION_DENIED" } });
    expect(await f.call("board_plan", { tasks: "x" }, "lead")).toMatchObject({
      status: "failed",
      failure: { code: "INVALID_ARGUMENT" },
    });
    expect(await f.call("board_plan", { parent: "T99", tasks: [{ title: "x" }] }, "lead")).toMatchObject({
      status: "failed",
      failure: { code: "NOT_FOUND" },
    });
    expect(f.board.tasks).toHaveLength(6);
    await f.dispose();
  });
});

describe("assign_task on a task that is already on the board", () => {
  it("hands out a planned task: the message carries the path and the requirements recorded earlier", async () => {
    const { f } = await planned();
    const result = await f.call("assign_task", { to: "Coder", taskId: "T3", title: "", detail: "" }, "lead");
    expect(output(result)).toMatchObject({
      task: { id: "T3", title: "接口", status: "assigned", assignee: { id: "agt_worker", name: "Coder" }, path: "T1 登录改造 › T2 后端" },
      messageId: "sent",
    });
    expect(result.detail).toEqual([{ label: "result", value: { taskId: "T3", title: "接口", assignee: "Coder" } }]);
    expect(f.board.service.assignTask).toHaveBeenCalledWith("spc_a", { kind: "coordinator" }, "T3", "agt_worker");
    const request = f.spaces.deliver.mock.calls[0]![0] as { text: string; taskId: string; to: unknown };
    expect(request.taskId).toBe("T3");
    expect(request.to).toEqual([{ kind: "agent", agentId: "agt_worker", name: "Coder" }]);
    expect(request.text.split("\n")[0]).toBe("任务 T3：接口（T1 登录改造 › T2 后端）");
    expect(request.text).toContain("POST /login");
    await f.dispose();
  });

  it("a task on the first level has no path in its message", async () => {
    const { f } = await planned();
    await f.call("assign_task", { to: "Coder", taskId: "T6" }, "lead");
    expect((f.spaces.deliver.mock.calls[0]![0] as { text: string }).text.split("\n")[0]).toBe("任务 T6：发布");
    await f.dispose();
  });

  it("puts the task back to planned when the message cannot be delivered", async () => {
    const { f } = await planned();
    f.spaces.deliver.mockRejectedValueOnce(new SpaceServiceError("DELIVERY_FAILED", "mailbox is not writable"));
    const result = await f.call("assign_task", { to: "Coder", taskId: "T3" }, "lead");
    expect(result).toMatchObject({ status: "failed", failure: { code: "DELIVERY_FAILED" } });
    expect(result.failure!.message).toContain("mailbox is not writable");
    expect(result.failure!.message).toContain("派之前的样子");
    const task = f.board.tasks.find((item) => item.id === "T3")!;
    expect(task.status).toBe("planned");
    expect(task.assignee).toBeUndefined();
    await f.dispose();
  });

  it("reassigns a task someone else holds, tells the new member, and undoes it when that fails", async () => {
    const { f } = await planned();
    await f.call("assign_task", { to: "Coder", taskId: "T3" }, "lead");
    await f.call("board_update", { op: "update_task", taskId: "T3", status: "in-progress" }, "member");
    const moved = await f.call("assign_task", { to: "Tester", taskId: "T3" }, "lead");
    expect(output(moved)).toMatchObject({ task: { id: "T3", status: "assigned", assignee: { name: "Tester" } } });
    expect((f.spaces.deliver.mock.calls.at(-1)![0] as { to: unknown }).to).toEqual([
      { kind: "agent", agentId: "agt_other", name: "Tester" },
    ]);
    f.spaces.deliver.mockRejectedValueOnce(new SpaceServiceError("DELIVERY_FAILED", "offline"));
    const back = await f.call("assign_task", { to: "Coder", taskId: "T3" }, "lead");
    expect(back.status).toBe("failed");
    expect(f.board.tasks.find((item) => item.id === "T3")).toMatchObject({ assignee: "agt_other", status: "assigned" });
    await f.dispose();
  });

  it("names the task when undoing fails too", async () => {
    const { f } = await planned();
    f.spaces.deliver.mockRejectedValueOnce(new SpaceServiceError("DELIVERY_FAILED", "offline"));
    (f.board.service.updateTask as ReturnType<typeof import("vitest").vi.fn>).mockRejectedValueOnce(new Error("disk full"));
    const result = await f.call("assign_task", { to: "Coder", taskId: "T3" }, "lead");
    expect(result.failure!.message).toContain("T3");
    expect(result.failure!.message).toContain("disk full");
    expect(result.failure!.message).toContain("planned");
    await f.dispose();
  });

  it("asks for one of the two ways, and refuses groups and unknown tasks", async () => {
    const { f } = await planned();
    const both = await f.call("assign_task", { to: "Coder", taskId: "T3", title: "另一个标题", detail: "d" }, "lead");
    expect(both).toMatchObject({ status: "failed", failure: { code: "INVALID_ARGUMENT" } });
    expect(both.failure!.message).toContain("二选一");
    expect((await f.call("assign_task", { to: "Coder" }, "lead")).failure!.message).toContain("二选一");
    expect(await f.call("assign_task", { to: "Coder", taskId: "T2" }, "lead")).toMatchObject({
      status: "failed",
      failure: { code: "CONFLICT" },
    });
    expect(await f.call("assign_task", { to: "Coder", taskId: "T99" }, "lead")).toMatchObject({
      status: "failed",
      failure: { code: "NOT_FOUND" },
    });
    expect(f.spaces.deliver).not.toHaveBeenCalled();
    await f.dispose();
  });

  it("a new task can be created under a planned one", async () => {
    const { f } = await planned();
    const result = await f.call("assign_task", { to: "Coder", title: "登录页", detail: "d", parent: "T5" }, "lead");
    expect(output(result)).toMatchObject({ task: { id: "T7", path: "T1 登录改造 › T5 前端", status: "assigned" } });
    expect(f.board.tasks.at(-1)).toMatchObject({ id: "T7", parent: "T5" });
    await f.dispose();
  });
});

describe("board_read on a tree", () => {
  async function working() {
    const { f } = await planned();
    await f.call("assign_task", { to: "Coder", taskId: "T3" }, "lead");
    await f.call("board_update", { op: "update_task", taskId: "T3", status: "done", note: "接口好了" }, "member");
    await f.call("assign_task", { to: "Coder", taskId: "T4" }, "lead");
    await f.call("board_update", { op: "post_notice", text: "周五发版" }, "lead");
    return f;
  }

  it("without arguments gives the first level, the whole-board counts, the caller's own open tasks and the notices", async () => {
    const f = await working();
    const read = output(await f.call("board_read", {}, "member"));
    expect(read.tasks).toEqual([
      { id: "T1", title: "登录改造", status: "assigned", progress: { done: 1, total: 3, blocked: 0 }, children: 2 },
      { id: "T6", title: "发布", status: "planned" },
    ]);
    expect(read.summary).toEqual({ planned: 2, assigned: 1, "in-progress": 0, blocked: 0, done: 1, total: 4 });
    expect(read.mine).toEqual([
      { id: "T4", title: "令牌", status: "assigned", assignee: { id: "agt_worker", name: "Coder" }, path: "T1 登录改造 › T2 后端" },
    ]);
    expect(read.notices).toHaveLength(1);
    // The requirements are only returned for a single task.
    expect(JSON.stringify(read)).not.toContain("刷新令牌");
    const lead = output(await f.call("board_read", {}, "lead"));
    expect(lead.mine).toBeUndefined();
    expect(lead.tasks).toEqual(read.tasks);
    await f.dispose();
  });

  it("goes down from one task; several levels at once say who is under whom", async () => {
    const f = await working();
    const one = output(await f.call("board_read", { under: "T2" }, "lead"));
    expect(one.tasks).toEqual([
      { id: "T4", title: "令牌", status: "assigned", assignee: { id: "agt_worker", name: "Coder" } },
      { id: "T3", title: "接口", status: "done", assignee: { id: "agt_worker", name: "Coder" }, note: "接口好了" },
    ]);
    expect(one.notices).toBeUndefined();
    const two = output(await f.call("board_read", { under: "T1", depth: 2 }, "lead"));
    expect(two.tasks.map((task: { id: string; parent?: string }) => [task.id, task.parent])).toEqual([
      ["T2", "T1"],
      ["T4", "T2"],
      ["T3", "T2"],
      ["T5", "T1"],
    ]);
    await f.dispose();
  });

  it("gives one task in full, with its path and its direct subtasks", async () => {
    const f = await working();
    const leaf = output(await f.call("board_read", { taskId: "T4" }, "lead"));
    expect(leaf.task).toMatchObject({ id: "T4", detail: "刷新令牌", status: "assigned", path: "T1 登录改造 › T2 后端" });
    expect(leaf.tasks).toEqual([]);
    const group = output(await f.call("board_read", { taskId: "T2" }, "lead"));
    expect(group.task).toMatchObject({ id: "T2", status: "assigned", progress: { done: 1, total: 2, blocked: 0 }, children: 2 });
    expect(group.task.assignee).toBeUndefined();
    expect(group.tasks.map((task: { id: string }) => task.id)).toEqual(["T4", "T3"]);
    await f.dispose();
  });

  it("finds tasks across the tree by status or assignee, each with its path", async () => {
    const f = await working();
    const waiting = output(await f.call("board_read", { status: "planned" }, "lead"));
    expect(waiting.tasks).toEqual([
      { id: "T5", title: "前端", status: "planned", path: "T1 登录改造" },
      { id: "T6", title: "发布", status: "planned" },
    ]);
    const theirs = output(await f.call("board_read", { assignee: "Coder", status: "done" }, "lead"));
    expect(theirs.tasks.map((task: { id: string }) => task.id)).toEqual(["T3"]);
    await f.dispose();
  });

  it("pages, also when the numbers arrive as text from the command line", async () => {
    const f = setup(headers, { members });
    await f.call("board_plan", { tasks: Array.from({ length: 5 }, (_, index) => ({ title: `t${index + 1}` })) }, "lead");
    const first = output(await f.call("board_read", { limit: "2" }, "lead"));
    expect(first.tasks.map((task: { id: string }) => task.id)).toEqual(["T1", "T2"]);
    expect(first.nextCursor).toBe("2");
    const second = output(await f.call("board_read", { limit: 2, cursor: first.nextCursor }, "lead"));
    expect(second.tasks.map((task: { id: string }) => task.id)).toEqual(["T3", "T4"]);
    expect(await f.call("board_read", { limit: "many" }, "lead")).toMatchObject({
      status: "failed",
      failure: { code: "INVALID_ARGUMENT" },
    });
    await f.dispose();
  });

  it("takes one way of reading at a time", async () => {
    const f = await working();
    const mixed = await f.call("board_read", { under: "T1", status: "planned" }, "lead");
    expect(mixed).toMatchObject({ status: "failed", failure: { code: "INVALID_ARGUMENT" } });
    expect(mixed.failure!.message).toContain("一次只能用一种");
    await f.dispose();
  });
});

describe("board_update on a tree", () => {
  it("moves a task under another one or back to the first level, and takes a task back", async () => {
    const { f } = await planned();
    const moved = output(await f.call("board_update", { op: "update_task", taskId: "T6", parent: "T5" }, "lead"));
    expect(moved).toMatchObject({ id: "T6", path: "T1 登录改造 › T5 前端" });
    const out = output(await f.call("board_update", { op: "update_task", taskId: "T6", parent: "" }, "lead"));
    expect(out.path).toBeUndefined();
    expect(f.board.service.updateTask).toHaveBeenLastCalledWith("spc_a", { kind: "coordinator" }, "T6", { parent: null });
    await f.call("assign_task", { to: "Coder", taskId: "T6" }, "lead");
    const back = output(await f.call("board_update", { op: "update_task", taskId: "T6", status: "planned" }, "lead"));
    expect(back.status).toBe("planned");
    expect(back.assignee).toBeUndefined();
    await f.dispose();
  });

  it("cancelling a task with subtasks reports the derived state", async () => {
    const { f } = await planned();
    const cancelled = output(await f.call("board_update", { op: "update_task", taskId: "T2", status: "cancelled" }, "lead"));
    expect(cancelled).toMatchObject({ id: "T2", status: "cancelled" });
    expect(f.board.tasks.filter((task) => task.status === "cancelled").map((task) => task.id)).toEqual(["T2", "T3", "T4"]);
    await f.dispose();
  });
});

describe("prompts", () => {
  it("tell the coordinator when to plan a tree and that planning notifies nobody", () => {
    expect(DRAFTS.coordinator).toContain("board_plan 拆成树");
    expect(DRAFTS.coordinator).toContain("记了不派，就没有人做");
    expect(DRAFTS.coordinator).toContain("board_read 的 under");
    expect(DRAFTS.board_update).not.toContain("assignee（改派）");
  });

  it("tell a Worker how to look at the tasks next to its own, in tool and in command form", () => {
    expect(DRAFTS.worker).toContain("board_read 的 under");
    expect(workerRoleTextForCommands()).toContain("actspace space board --under");
    expect(workerRoleTextForCommands()).not.toContain("board_read");
  });
});
