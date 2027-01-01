import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MainAgentInbox } from "@actspace/agent";
import { createBoardService } from "@actspace/space-board";
import { afterEach, describe, expect, it } from "vitest";
import { begin, finish, fixture } from "./helpers.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("result notice with the real board", () => {
  it("lists the Worker's unfinished tasks from the board, and leaves finished ones out", async () => {
    const boardRoot = await mkdtemp(join(tmpdir(), "space-e-board-"));
    const board = createBoardService({ dataRoot: boardRoot });
    cleanups.push(async () => {
      await board.dispose();
      await rm(boardRoot, { force: true, recursive: true });
    });
    const f = await fixture({ board }),
      s = f.detail.space,
      member = s.members[0]!,
      session = f.handles.get(member.sessionId)!.session;
    const coordinator = { kind: "coordinator" } as const;
    await board.addTask(s.id, coordinator, { title: "Write the parser", detail: "d", assignee: member.agentId });
    await board.addTask(s.id, coordinator, { title: "Old chore", detail: "d", assignee: member.agentId });
    await board.updateTask(s.id, coordinator, "T2", { status: "done" });
    await board.addTask(s.id, coordinator, { title: "Someone else's", detail: "d", assignee: "agt_other" });
    const run = await begin(session);
    await finish(session, run, "completed", { reason: "completed", finalText: "all done" });
    await f.service.sessionChanged(session.header.sessionId);
    const notice = String(new MainAgentInbox(f.handles.get(s.coordinator.sessionId)!.session).pending()[0]!.content);
    expect(notice).toContain("T1: Write the parser");
    expect(notice).not.toContain("Old chore");
    expect(notice).not.toContain("Someone else's");
  });

  it("carries the progress of the task the Worker just finished, and says what is still not handed out under it", async () => {
    const boardRoot = await mkdtemp(join(tmpdir(), "space-e-board-"));
    const board = createBoardService({ dataRoot: boardRoot });
    cleanups.push(async () => {
      await board.dispose();
      await rm(boardRoot, { force: true, recursive: true });
    });
    const f = await fixture({ board }),
      s = f.detail.space,
      member = s.members[0]!,
      session = f.handles.get(member.sessionId)!.session;
    const coordinator = { kind: "coordinator" } as const;
    await board.planTasks(s.id, coordinator, {
      tasks: [{ title: "Backend", children: [{ title: "Login" }, { title: "Tokens" }, { title: "Audit" }] }],
    });
    await board.assignTask(s.id, coordinator, "T2", member.agentId);
    await board.assignTask(s.id, coordinator, "T3", member.agentId);
    await board.updateTask(s.id, { kind: "worker", agentId: member.agentId }, "T2", { status: "done" });
    const run = await begin(session);
    await finish(session, run, "completed", { reason: "completed", finalText: "login is in" });
    await f.service.sessionChanged(session.header.sessionId);
    const notice = String(new MainAgentInbox(f.handles.get(s.coordinator.sessionId)!.session).pending()[0]!.content);
    expect(notice).toContain("它名下还没做完的任务：T3: Tokens（T1 Backend 1/3）");
    expect(notice).toContain("它最近做完的任务：T2: Login（T1 Backend 1/3）");
    expect(notice).toContain("T1 Backend 下面还有 1 条任务没有派给任何人");
  });
});
