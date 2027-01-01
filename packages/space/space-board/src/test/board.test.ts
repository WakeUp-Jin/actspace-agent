import { appendFile, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCordisRoot } from "@actspace/cordis-adapter";
import {
  BOARD_DIGEST_MAX_NOTICES,
  BoardPermissionError,
  type BoardActor,
  type BoardChange,
  type SpaceBoardService,
} from "@actspace/shared";
import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextRegistration } from "@actspace/shared";
import { apply, inject } from "../plugin.js";
import { manifest } from "../manifest.js";
import { SPACE_BOARD_SERVICE } from "../service-keys.js";
import { createBoardService, type BoardManager } from "../service.js";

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
  const dir = await mkdtemp(join(tmpdir(), "space-board-"));
  directories.push(dir);
  return dir;
}
function open(dataRoot: string): BoardManager {
  const service = createBoardService({ dataRoot });
  services.push(service);
  return service;
}
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected the call to be rejected.");
}
const boardFile = (dataRoot: string, space = SPACE) => join(dataRoot, "spaces", space, "board.jsonl");

describe("board permission table (V1-05 section 3)", () => {
  it("read: everyone, including a Worker, can read", async () => {
    const board = open(await root());
    await board.addTask(SPACE, lead, { title: "t", detail: "d", assignee: alice.agentId });
    await board.postNotice(SPACE, lead, "hello");
    const snapshot = await board.read(SPACE);
    expect(snapshot.tasks.map((task) => task.id)).toEqual(["T1"]);
    expect(snapshot.notices.map((notice) => notice.id)).toEqual(["N1"]);
  });

  it("add task: only the coordinator; a Worker gets a reason that says what to do instead", async () => {
    const board = open(await root());
    const task = await board.addTask(SPACE, lead, { title: "Build", detail: "make it", assignee: alice.agentId });
    expect(task).toMatchObject({ id: "T1", status: "assigned", assignee: "agt_alice" });
    const error = await rejection(board.addTask(SPACE, alice, { title: "x", detail: "", assignee: alice.agentId }));
    expect(error).toBeInstanceOf(BoardPermissionError);
    expect(error).toMatchObject({ code: "BOARD_PERMISSION_DENIED", action: "add-task" });
    expect((error as Error).message).toContain("告诉协调 Agent");
    expect((await board.read(SPACE)).tasks).toHaveLength(1);
  });

  it("update task: the coordinator may change any task and reassign or cancel it", async () => {
    const board = open(await root());
    await board.addTask(SPACE, lead, { title: "Build", detail: "d", assignee: alice.agentId });
    const updated = await board.updateTask(SPACE, lead, "T1", {
      assignee: bob.agentId,
      title: "Build v2",
      status: "in-progress",
      note: "moved",
    });
    expect(updated).toMatchObject({ assignee: "agt_bob", title: "Build v2", status: "in-progress", note: "moved" });
    expect(await board.updateTask(SPACE, lead, "T1", { status: "cancelled" })).toMatchObject({ status: "cancelled" });
  });

  it("update task: a Worker may change status and note of its own task only", async () => {
    const board = open(await root());
    await board.addTask(SPACE, lead, { title: "Build", detail: "d", assignee: alice.agentId });
    expect(await board.updateTask(SPACE, alice, "T1", { status: "done", note: "shipped" })).toMatchObject({
      status: "done",
      note: "shipped",
    });
    const other = await rejection(board.updateTask(SPACE, bob, "T1", { status: "blocked", note: "x" }));
    expect(other).toMatchObject({ code: "BOARD_PERMISSION_DENIED", action: "update-task" });
    expect((other as Error).message).toContain("agt_alice");
    expect((other as Error).message).toContain("只能改派给自己的任务");
    for (const patch of [{ assignee: "agt_bob" }, { title: "x" }, { detail: "x" }]) {
      const error = await rejection(board.updateTask(SPACE, alice, "T1", patch));
      expect(error).toMatchObject({ code: "BOARD_PERMISSION_DENIED", action: "update-task" });
      expect((error as Error).message).toContain("status 和 note");
    }
    expect((await board.read(SPACE)).tasks[0]).toMatchObject({ assignee: "agt_alice", title: "Build", status: "done" });
  });

  it("post notice: the coordinator and Workers can", async () => {
    const board = open(await root());
    expect(await board.postNotice(SPACE, lead, "from lead")).toMatchObject({
      id: "N1",
      author: { kind: "coordinator" },
    });
    expect(await board.postNotice(SPACE, alice, "from alice")).toMatchObject({
      id: "N2",
      author: { kind: "worker", agentId: "agt_alice" },
    });
  });

  it("withdraw notice: the coordinator any, a Worker only its own", async () => {
    const board = open(await root());
    await board.postNotice(SPACE, lead, "lead notice");
    await board.postNotice(SPACE, alice, "alice notice");
    await board.postNotice(SPACE, bob, "bob notice");
    const denied = await rejection(board.withdrawNotice(SPACE, alice, "N1"));
    expect(denied).toMatchObject({ code: "BOARD_PERMISSION_DENIED", action: "withdraw-notice" });
    expect((denied as Error).message).toContain("协调 Agent");
    expect(((await rejection(board.withdrawNotice(SPACE, alice, "N3"))) as Error).message).toContain("agt_bob");
    expect(await board.withdrawNotice(SPACE, alice, "N2")).toMatchObject({ id: "N2", withdrawnAt: expect.any(String) });
    expect(await board.withdrawNotice(SPACE, lead, "N3")).toMatchObject({ id: "N3", withdrawnAt: expect.any(String) });
    expect(await board.withdrawNotice(SPACE, lead, "N1")).toMatchObject({ id: "N1", withdrawnAt: expect.any(String) });
    expect(await rejection(board.withdrawNotice(SPACE, lead, "N1"))).toMatchObject({ code: "CONFLICT" });
  });

  it("notices() answers the notices alone, the same ones a full read carries", async () => {
    const board = open(await root());
    await board.addTask(SPACE, lead, { title: "Build", detail: "d", assignee: alice.agentId });
    expect(await board.notices(SPACE)).toEqual([]);
    await board.postNotice(SPACE, lead, "one");
    await board.postNotice(SPACE, alice, "two");
    await board.withdrawNotice(SPACE, lead, "N1");
    const notices = await board.notices(SPACE);
    expect(notices.map(notice => [notice.id, notice.withdrawnAt !== undefined])).toEqual([["N1", true], ["N2", false]]);
    expect(notices).toEqual((await board.read(SPACE)).notices);
  });

  it("answers missing tasks, empty patches and bad input with what to do", async () => {
    const board = open(await root());
    await board.addTask(SPACE, lead, { title: "Build", detail: "d", assignee: alice.agentId });
    expect(await rejection(board.updateTask(SPACE, lead, "T9", { note: "x" }))).toMatchObject({ code: "NOT_FOUND" });
    expect(await rejection(board.updateTask(SPACE, lead, "T1", {}))).toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(await rejection(board.updateTask(SPACE, lead, "T1", { status: "nope" as never }))).toMatchObject({
      code: "INVALID_ARGUMENT",
    });
    expect(await rejection(board.postNotice(SPACE, lead, "   "))).toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(await rejection(board.withdrawNotice(SPACE, lead, "N9"))).toMatchObject({ code: "NOT_FOUND" });
    expect(await rejection(board.read("../escape"))).toMatchObject({ code: "INVALID_ARGUMENT" });
  });
});

describe("board storage and state", () => {
  it("writes one checked row per change and replays them after a restart", async () => {
    const dataRoot = await root();
    const first = open(dataRoot);
    await first.addTask(SPACE, lead, { title: "A", detail: "da", assignee: alice.agentId });
    await first.updateTask(SPACE, alice, "T1", { status: "in-progress" });
    await first.postNotice(SPACE, lead, "n1");
    await first.withdrawNotice(SPACE, lead, "N1");
    await first.postNotice(SPACE, alice, "n2");
    const before = await first.read(SPACE);
    await first.dispose();
    const rows = (await readFile(boardFile(dataRoot), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(rows.map((row) => row.record.type)).toEqual([
      "task-added",
      "task-updated",
      "notice-added",
      "notice-withdrawn",
      "notice-added",
    ]);
    expect(rows.every((row) => typeof row.checksum === "string")).toBe(true);
    const second = open(dataRoot);
    expect(await second.read(SPACE)).toEqual(before);
    // Ids continue where the log left off.
    expect(await second.addTask(SPACE, lead, { title: "B", detail: "", assignee: bob.agentId })).toMatchObject({
      id: "T2",
    });
    expect(await second.postNotice(SPACE, lead, "n3")).toMatchObject({ id: "N3" });
  });

  it("records doneAt the first time a task is done, keeps it through reopen and re-done, and replays it", async () => {
    const dataRoot = await root();
    let clock = Date.parse("2026-12-06T08:00:00.000Z");
    const service = createBoardService({ dataRoot, now: () => new Date(clock) });
    services.push(service);
    const added = await service.addTask(SPACE, lead, { title: "A", detail: "", assignee: alice.agentId });
    expect(added.doneAt).toBeUndefined();
    clock += 60_000;
    await service.updateTask(SPACE, alice, "T1", { status: "in-progress" });
    expect((await service.read(SPACE)).tasks[0]!.doneAt).toBeUndefined();
    clock += 60_000;
    const done = await service.updateTask(SPACE, alice, "T1", { status: "done" });
    const firstDoneAt = "2026-12-06T08:02:00.000Z";
    expect((await service.read(SPACE)).tasks[0]!.doneAt).toBe(firstDoneAt);
    expect(done.status).toBe("done");
    clock += 60_000;
    await service.updateTask(SPACE, lead, "T1", { status: "in-progress" });
    clock += 60_000;
    await service.updateTask(SPACE, alice, "T1", { status: "done" });
    expect((await service.read(SPACE)).tasks[0]!.doneAt).toBe(firstDoneAt);
    const before = await service.read(SPACE);
    await service.dispose();
    const replayed = open(dataRoot);
    expect(await replayed.read(SPACE)).toEqual(before);
    expect((await replayed.read(SPACE)).tasks[0]!.doneAt).toBe(firstDoneAt);
  });

  it("pushes doneAt in the board-changed event of the update that completes the task", async () => {
    const dataRoot = await root();
    const service = open(dataRoot);
    const changes: BoardChange[] = [];
    service.observe(SPACE, (change) => changes.push(change));
    await service.addTask(SPACE, lead, { title: "A", detail: "", assignee: alice.agentId });
    await service.updateTask(SPACE, alice, "T1", { status: "done" });
    const last = changes.at(-1)!;
    expect(last.type).toBe("task-updated");
    expect(last.type === "task-updated" && last.task.doneAt).toEqual(expect.any(String));
  });

  it("cuts a half-written tail on restart, keeps every earlier row and saves the evidence", async () => {
    const dataRoot = await root();
    const first = open(dataRoot);
    await first.addTask(SPACE, lead, { title: "A", detail: "", assignee: alice.agentId });
    await first.postNotice(SPACE, lead, "kept");
    await first.dispose();
    await appendFile(boardFile(dataRoot), '{"seq":3,"record":{"type":"notice-added","notice":{"id":"N2","te');
    const second = open(dataRoot);
    const snapshot = await second.read(SPACE);
    expect(snapshot.tasks.map((task) => task.id)).toEqual(["T1"]);
    expect(snapshot.notices.map((notice) => notice.text)).toEqual(["kept"]);
    expect(snapshot.version).toBe(2);
    expect((await readdir(join(dataRoot, "spaces", SPACE, "recovery"))).length).toBe(1);
    expect(await second.postNotice(SPACE, lead, "after")).toMatchObject({ id: "N2" });
    const rows = (await readFile(boardFile(dataRoot), "utf8")).trim().split("\n");
    expect(rows).toHaveLength(3);
  });

  it("serialises concurrent writes of one Space so ids never repeat", async () => {
    const board = open(await root());
    const tasks = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        board.addTask(SPACE, lead, { title: `t${i}`, detail: "", assignee: alice.agentId }),
      ),
    );
    expect(tasks.map((task) => task.id)).toEqual(Array.from({ length: 12 }, (_, i) => `T${i + 1}`));
    const notices = await Promise.all(Array.from({ length: 5 }, (_, i) => board.postNotice(SPACE, alice, `n${i}`)));
    expect(new Set(notices.map((notice) => notice.id)).size).toBe(5);
  });

  it("emits board-changed content after each durable change, with seq, time and author", async () => {
    const board = open(await root());
    const seen: BoardChange[] = [];
    const stop = board.observe(SPACE, (change) => seen.push(change));
    await board.addTask(SPACE, lead, { title: "A", detail: "", assignee: alice.agentId });
    await board.updateTask(SPACE, alice, "T1", { status: "done" });
    // A no-op update is a retry, not a change.
    await board.updateTask(SPACE, alice, "T1", { status: "done" });
    await board.postNotice(SPACE, alice, "hi");
    stop();
    await board.postNotice(SPACE, alice, "unseen");
    expect(seen.map((change) => [change.seq, change.type, change.by.kind])).toEqual([
      [1, "task-added", "coordinator"],
      [2, "task-updated", "worker"],
      [3, "notice-added", "worker"],
    ]);
    expect(seen[1]).toMatchObject({ taskId: "T1", patch: { status: "done" } });
  });

  it("a failing listener neither blocks the write nor other listeners", async () => {
    const dataRoot = await root();
    const errors: unknown[] = [];
    const board = createBoardService({ dataRoot, onError: (error) => errors.push(error) });
    services.push(board);
    const seen: BoardChange[] = [];
    board.observe(SPACE, () => {
      throw new Error("listener broke");
    });
    board.observe(SPACE, (change) => seen.push(change));
    await board.postNotice(SPACE, lead, "x");
    expect(seen).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  it("lists a member's unfinished tasks in id order", async () => {
    const board = open(await root());
    for (const [assignee, title] of [
      [alice, "a1"],
      [bob, "b1"],
      [alice, "a2"],
      [alice, "a3"],
      [alice, "a4"],
    ] as const)
      await board.addTask(SPACE, lead, { title, detail: "", assignee: assignee.agentId });
    await board.updateTask(SPACE, alice, "T3", { status: "in-progress" });
    await board.updateTask(SPACE, alice, "T4", { status: "done" });
    await board.updateTask(SPACE, lead, "T5", { status: "cancelled" });
    expect((await board.openWorkOf(SPACE, alice.agentId)).tasks.map((task) => `${task.id}:${task.status}`)).toEqual([
      "T1:assigned",
      "T3:in-progress",
    ]);
    await board.updateTask(SPACE, alice, "T1", { status: "blocked", note: "waiting" });
    expect((await board.openWorkOf(SPACE, alice.agentId)).tasks.map((task) => task.id)).toEqual(["T1", "T3"]);
    expect(await board.openWorkOf(SPACE, "agt_nobody")).toEqual({ tasks: [], groups: [] });
  });

  it("forget closes the board and rejects later use; a new service sees the file untouched", async () => {
    const dataRoot = await root();
    const board = open(dataRoot);
    await board.postNotice(SPACE, lead, "x");
    await board.forget(SPACE);
    expect(await rejection(board.read(SPACE))).toMatchObject({ code: "NOT_FOUND" });
    expect((await stat(boardFile(dataRoot))).isFile()).toBe(true);
    expect((await open(dataRoot).read(SPACE)).notices).toHaveLength(1);
  });

  it("keeps Spaces apart", async () => {
    const board = open(await root());
    await board.addTask("spc_a", lead, { title: "a", detail: "", assignee: alice.agentId });
    await board.addTask("spc_b", lead, { title: "b", detail: "", assignee: alice.agentId });
    expect((await board.read("spc_a")).tasks.map((task) => task.title)).toEqual(["a"]);
    expect((await board.read("spc_b")).tasks.map((task) => task.title)).toEqual(["b"]);
    expect((await board.openWorkOf("spc_a", alice.agentId)).tasks.map((task) => task.title)).toEqual(["a"]);
  });
});

describe("notice digest (V1-05 section 5)", () => {
  it("is empty and version 0 until a notice exists or the board is loaded", async () => {
    const board = open(await root());
    expect(board.noticeDigest(SPACE)).toEqual({ version: 0, notices: [], text: "" });
    await board.read(SPACE);
    expect(board.noticeDigest(SPACE).version).toBe(0);
  });

  it("changes version only when a notice changes, never for task changes", async () => {
    const board = open(await root());
    await board.postNotice(SPACE, lead, "first");
    const one = board.noticeDigest(SPACE);
    expect(one.version).toBe(1);
    await board.addTask(SPACE, lead, { title: "t", detail: "", assignee: alice.agentId });
    await board.updateTask(SPACE, alice, "T1", { status: "done" });
    expect(board.noticeDigest(SPACE)).toBe(one);
    await board.postNotice(SPACE, alice, "second");
    const two = board.noticeDigest(SPACE);
    expect(two.version).toBe(4);
    expect(two.notices.map((notice) => notice.id)).toEqual(["N1", "N2"]);
    expect(two.text).toContain("first");
    expect(two.text).toContain("second");
  });

  it("drops withdrawn notices and keeps the latest 20 while board read still has everything", async () => {
    const board = open(await root());
    for (let i = 1; i <= 21; i++) await board.postNotice(SPACE, lead, `notice ${i}`);
    const digest = board.noticeDigest(SPACE);
    expect(digest.notices).toHaveLength(BOARD_DIGEST_MAX_NOTICES);
    expect(digest.notices[0]!.id).toBe("N2");
    expect(digest.notices.at(-1)!.id).toBe("N21");
    expect(digest.text).not.toContain("notice 1\n");
    expect((await board.read(SPACE)).notices).toHaveLength(21);
    await board.withdrawNotice(SPACE, lead, "N21");
    // "Latest 20 that are not withdrawn": with N21 gone, the oldest one fits again.
    expect(board.noticeDigest(SPACE).notices.map((notice) => notice.id)).toEqual(
      Array.from({ length: 20 }, (_, i) => `N${i + 1}`),
    );
    expect((await board.read(SPACE)).notices.find((notice) => notice.id === "N21")?.withdrawnAt).toBeDefined();
  });

  it("is restored from the log after a restart", async () => {
    const dataRoot = await root();
    const first = open(dataRoot);
    await first.postNotice(SPACE, lead, "a");
    await first.postNotice(SPACE, lead, "b");
    await first.withdrawNotice(SPACE, lead, "N1");
    const digest = first.noticeDigest(SPACE);
    await first.dispose();
    const second = open(dataRoot);
    await second.read(SPACE);
    expect(second.noticeDigest(SPACE)).toEqual(digest);
  });
});

describe("plugin", () => {
  /** A registry stand-in: what a plugin registers is what it can read back. */
  const textsService = (() => {
    const entries = new Map<string, ContextTextRegistration>();
    return {
      register: (entry: ContextTextRegistration) => {
        entries.set(entry.id, entry);
        return () => entries.delete(entry.id);
      },
      get: (id: string, variables: Record<string, unknown> = {}) =>
        (entries.get(id)?.text ?? `missing text ${id}`).replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
          String(variables[key]),
        ),
    };
  })();
  function fakeContext(dataRoot: string) {
    const provided = new Map<string, unknown>(),
      effects: Array<() => unknown> = [];
    const ctx = {
      get: (id: string) =>
        provided.get(id) ??
        (id === "actspace.host.session" ? { dataRoot } : id === CONTEXT_TEXTS_SERVICE_ID ? textsService : undefined),
      provide: (id: string, value: unknown) => provided.set(id, value),
      effect: (factory: () => unknown) => {
        const cleanup = factory();
        if (typeof cleanup === "function") effects.push(cleanup as () => unknown);
      },
    };
    return {
      ctx: ctx as never,
      provided,
      dispose: async () => {
        for (const remove of effects.splice(0)) await remove();
      },
    };
  }

  it("keeps the inject list and the manifest in step and provides its service", () => {
    expect([...inject]).toEqual([...(manifest.behaviors[0]?.injects ?? [])]);
    expect(manifest.behaviors[0]?.provides).toEqual([SPACE_BOARD_SERVICE.id]);
  });

  it("two copies installed side by side do not share boards, ids or listeners", async () => {
    const one = fakeContext(await root()),
      two = fakeContext(await root());
    apply(one.ctx);
    apply(two.ctx);
    const first = one.provided.get(SPACE_BOARD_SERVICE.id) as SpaceBoardService,
      second = two.provided.get(SPACE_BOARD_SERVICE.id) as SpaceBoardService;
    expect(first).not.toBe(second);
    const seen: BoardChange[] = [];
    second.observe(SPACE, (change) => seen.push(change));
    expect(await first.postNotice(SPACE, lead, "only in first")).toMatchObject({ id: "N1" });
    expect(await second.postNotice(SPACE, lead, "only in second")).toMatchObject({ id: "N1" });
    expect(first.noticeDigest(SPACE).text).toContain("only in first");
    expect(first.noticeDigest(SPACE).text).not.toContain("only in second");
    expect(seen).toHaveLength(1);
    await one.dispose();
    await two.dispose();
  });

  it("requires the Host session service", () => {
    expect(() => apply({ get: () => undefined } as never)).toThrow("requires actspace.host.session");
  });

  it("mounts in a real Cordis root", async () => {
    const dataRoot = await root();
    const cordis = await createCordisRoot();
    cordis.context.provide?.("actspace.host.session", { dataRoot });
    cordis.context.provide?.(CONTEXT_TEXTS_SERVICE_ID, textsService);
    await cordis.mount("board-test", ({ context }) => apply(context!));
    const service = cordis.getService<SpaceBoardService>("space.board")!;
    expect(await service.postNotice(SPACE, lead, "mounted")).toMatchObject({ id: "N1" });
    await cordis.dispose();
  });
});
