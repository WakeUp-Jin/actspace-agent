import { describe, expect, it } from "vitest";
import { ContextSupplements, type ContextSession } from "@actspace/context-engine";
import { codecs, SUPPLEMENT_EVENT } from "@actspace/context-engine/codec";
import { SessionJournal, createCompactionTransaction, createCoreCodecRegistry } from "@actspace/session-journal";
import { SpaceServiceError } from "@actspace/shared";
import { TOOL_SPACE_PLUGIN_ID } from "../manifest.js";
import { createSpaceSource } from "../context.js";
import { HISTORY_TOOL_NAME } from "../gate.js";
import { headers, output, setup } from "./helpers.js";

const members = [
  { agentId: "agt_worker", name: "Coder", description: "codes", local: true },
  { agentId: "agt_other", name: "Tester", description: "tests", local: true },
];

describe("assign_task", () => {
  it("records a task and sends the member a message with its id and the requirements", async () => {
    const f = setup(headers, { members });
    const result = await f.call(
      "assign_task",
      { to: "Coder", title: "Build it", detail: "Make the thing work" },
      "lead",
    );
    expect(result.status).toBe("completed");
    expect(output(result)).toMatchObject({
      task: { id: "T1", status: "assigned", assignee: { id: "agt_worker", name: "Coder" } },
      messageId: "sent",
    });
    // 对话里的一行「派活 T1 给 Coder：…」从结果详情读任务编号和负责人名字。
    expect(result.detail).toEqual([{ label: "result", value: { taskId: "T1", title: "Build it", assignee: "Coder" } }]);
    expect(f.board.tasks).toMatchObject([{ id: "T1", assignee: "agt_worker", status: "assigned" }]);
    expect(f.spaces.deliver).toHaveBeenCalledTimes(1);
    const request = f.spaces.deliver.mock.calls[0]![0] as { from: unknown; to: unknown; text: string };
    expect(request.from).toEqual({ kind: "coordinator" });
    expect(request.to).toEqual([{ kind: "agent", agentId: "agt_worker", name: "Coder" }]);
    expect(request.text).toContain("T1");
    expect(request.text).toContain("Build it");
    expect(request.text).toContain("Make the thing work");
    expect(f.spaces.deliver.mock.calls[0]![0]).toMatchObject({ taskId: "T1" });
    await f.dispose();
  });

  it("cancels the task and reports an error when the message cannot be delivered", async () => {
    const f = setup(headers, { members });
    f.spaces.deliver.mockRejectedValueOnce(new SpaceServiceError("DELIVERY_FAILED", "mailbox is not writable"));
    const result = await f.call("assign_task", { to: "agt_worker", title: "Build it", detail: "d" }, "lead");
    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "DELIVERY_FAILED", message: expect.stringContaining("mailbox is not writable") },
    });
    expect(result.failure!.message).toContain("已取消");
    expect(f.board.tasks).toMatchObject([
      { id: "T1", status: "cancelled", note: expect.stringContaining("mailbox is not writable") },
    ]);
    await f.dispose();
  });

  it("says so when the task could not be cancelled either, and names the task to cancel", async () => {
    const f = setup(headers, { members });
    f.spaces.deliver.mockRejectedValueOnce(new SpaceServiceError("DELIVERY_FAILED", "no mailbox"));
    (f.board.service.updateTask as ReturnType<typeof import("vitest").vi.fn>).mockRejectedValueOnce(
      new Error("disk full"),
    );
    const result = await f.call("assign_task", { to: "agt_worker", title: "Build it", detail: "d" }, "lead");
    expect(result.status).toBe("failed");
    expect(result.failure!.message).toContain("T1");
    expect(result.failure!.message).toContain("disk full");
    await f.dispose();
  });

  it("refuses an unknown or ambiguous member before anything is recorded", async () => {
    const f = setup(headers, { members });
    const result = await f.call("assign_task", { to: "Nobody", title: "x", detail: "y" }, "lead");
    expect(result).toMatchObject({ status: "failed", failure: { code: "NOT_MEMBER" } });
    expect(f.board.tasks).toEqual([]);
    expect(f.spaces.deliver).not.toHaveBeenCalled();
    await f.dispose();
  });
});

describe("coordinator-only tools refuse a Worker even through a captured executor", () => {
  it.each([
    ["assign_task", { to: "agt_worker", title: "x", detail: "y" }],
    ["board_plan", { tasks: [{ title: "x" }] }],
    ["reply_external", { eventId: "e1", text: "hi" }],
    ["propose_subscription", { source: "feishu", reason: "r" }],
  ])("%s", async (name, args) => {
    const f = setup(headers, { members, withSubscription: true });
    const result = await f.call(name, args, "member");
    expect(result).toMatchObject({
      status: "failed",
      failure: { code: "BOARD_PERMISSION_DENIED", message: expect.stringContaining("只有协调 Agent") },
    });
    expect(f.board.tasks).toEqual([]);
    expect(f.subscription.replyExternal).not.toHaveBeenCalled();
    expect(f.subscription.propose).not.toHaveBeenCalled();
    await f.dispose();
  });
});

describe("board_update and board_read", () => {
  it("takes the author from the session, so a Worker cannot act as someone else", async () => {
    const f = setup(headers, { members });
    await f.call("assign_task", { to: "agt_worker", title: "Mine", detail: "d" }, "lead");
    await f.call("assign_task", { to: "agt_other", title: "Theirs", detail: "d" }, "lead");
    const own = await f.call(
      "board_update",
      { op: "update_task", taskId: "T1", status: "in-progress", note: "started" },
      "member",
    );
    expect(own.status).toBe("completed");
    expect(output(own)).toMatchObject({ id: "T1", status: "in-progress", note: "started" });
    expect(f.board.service.updateTask).toHaveBeenLastCalledWith(
      "spc_a",
      { kind: "worker", agentId: "agt_worker" },
      "T1",
      { status: "in-progress", note: "started" },
    );
    const theirs = await f.call("board_update", { op: "update_task", taskId: "T2", status: "done" }, "member");
    expect(theirs).toMatchObject({
      status: "failed",
      failure: { code: "BOARD_PERMISSION_DENIED", message: expect.stringContaining("agt_other") },
    });
    const reassign = await f.call("board_update", { op: "update_task", taskId: "T1", assignee: "agt_other" }, "member");
    expect(reassign).toMatchObject({ status: "failed", failure: { code: "BOARD_PERMISSION_DENIED" } });
    expect(f.board.tasks[1]).toMatchObject({ status: "assigned" });
    await f.dispose();
  });

  it("lets the coordinator change any task and cancel it; reassigning goes through assign_task", async () => {
    const f = setup(headers, { members });
    await f.call("assign_task", { to: "agt_worker", title: "Mine", detail: "d" }, "lead");
    const changed = await f.call(
      "board_update",
      { op: "update_task", taskId: "T1", title: "Ours", status: "cancelled", note: "not needed" },
      "lead",
    );
    expect(output(changed)).toMatchObject({
      assignee: { id: "agt_worker", name: "Coder" },
      title: "Ours",
      status: "cancelled",
      note: "not needed",
    });
    expect(f.board.service.updateTask).toHaveBeenLastCalledWith("spc_a", { kind: "coordinator" }, "T1", {
      title: "Ours",
      status: "cancelled",
      note: "not needed",
    });
    // A silent reassignment would leave the new member unaware of the task.
    const reassign = await f.call("board_update", { op: "update_task", taskId: "T1", assignee: "Tester" }, "lead");
    expect(reassign).toMatchObject({ status: "failed", failure: { code: "INVALID_ARGUMENT" } });
    expect(reassign.failure!.message).toContain("assign_task");
    expect(f.board.tasks[0]).toMatchObject({ assignee: "agt_worker" });
    await f.dispose();
  });

  it("posts and withdraws notices; a Worker cannot withdraw someone else's", async () => {
    const f = setup(headers, { members });
    const posted = await f.call("board_update", { op: "post_notice", text: "Deploy at 5" }, "lead");
    expect(output(posted)).toMatchObject({ id: "N1", author: "coordinator", text: "Deploy at 5" });
    const denied = await f.call("board_update", { op: "withdraw_notice", noticeId: "N1" }, "member");
    expect(denied).toMatchObject({ status: "failed", failure: { code: "BOARD_PERMISSION_DENIED" } });
    expect(output(await f.call("board_update", { op: "post_notice", text: "Found a bug" }, "member"))).toMatchObject({
      id: "N2",
      author: "Coder",
    });
    expect(output(await f.call("board_update", { op: "withdraw_notice", noticeId: "N2" }, "member"))).toMatchObject({
      id: "N2",
      withdrawnAt: expect.any(String),
    });
    expect((await f.call("board_update", { op: "bogus" }, "lead")).failure?.code).toBe("INVALID_ARGUMENT");
    await f.dispose();
  });

  it("rejects board writes in an archived Space and from sessions outside any Space", async () => {
    const f = setup(headers, { members });
    f.infos.lead = { ...f.infos.lead!, archived: true };
    for (const [name, args] of [
      ["board_update", { op: "post_notice", text: "x" }],
      ["assign_task", { to: "agt_worker", title: "x", detail: "y" }],
    ] as const)
      expect(await f.call(name, args, "lead")).toMatchObject({ status: "failed", failure: { code: "ARCHIVED" } });
    expect(await f.call("board_update", { op: "post_notice", text: "x" }, "plain")).toMatchObject({
      status: "failed",
      failure: { code: "NOT_MEMBER" },
    });
    expect(f.board.notices).toEqual([]);
    expect(f.board.tasks).toEqual([]);
    await f.dispose();
  });

  it("reads tasks and notices with filters, and still finds the 21st-newest notice that the conversation no longer carries", async () => {
    const f = setup(headers, { members });
    await f.call("assign_task", { to: "agt_worker", title: "A", detail: "d" }, "lead");
    await f.call("assign_task", { to: "agt_other", title: "B", detail: "d" }, "lead");
    await f.call("board_update", { op: "update_task", taskId: "T2", status: "done" }, "lead");
    for (let i = 1; i <= 21; i++) await f.call("board_update", { op: "post_notice", text: `notice ${i}` }, "lead");
    await f.call("board_update", { op: "withdraw_notice", noticeId: "N21" }, "lead");
    const all = output(await f.call("board_read", {}, "member"));
    expect(all.tasks.map((t: { id: string }) => t.id)).toEqual(["T1", "T2"]);
    expect(all.notices).toHaveLength(20);
    const withdrawn = output(await f.call("board_read", { section: "notices", includeWithdrawn: true }, "lead"));
    expect(withdrawn.tasks).toBeUndefined();
    expect(withdrawn.notices).toHaveLength(21);
    expect(withdrawn.notices.find((n: { id: string }) => n.id === "N1")?.text).toBe("notice 1");
    const mine = output(await f.call("board_read", { section: "tasks", assignee: "Tester", status: "done" }, "member"));
    expect(mine).toMatchObject({ tasks: [{ id: "T2", assignee: { name: "Tester" } }] });
    expect(mine.notices).toBeUndefined();
    expect((await f.call("board_read", { status: "nope" }, "member")).failure?.code).toBe("INVALID_ARGUMENT");
    await f.dispose();
  });
});

describe("reply_external and propose_subscription", () => {
  it("replies through the subscription module in the caller's own Space and returns the send state", async () => {
    const f = setup(headers, { members, withSubscription: true });
    const result = await f.call("reply_external", { eventId: "evt_1", text: "thanks" }, "lead");
    expect(output(result)).toMatchObject({ replyId: "rpl_1", state: "sent" });
    expect(f.subscription.replyExternal).toHaveBeenCalledWith({ spaceId: "spc_a", eventId: "evt_1", text: "thanks" });
    await f.dispose();
  });

  it("returns the reason when replying is not allowed, and when the module is missing", async () => {
    const f = setup(headers, { members, withSubscription: true });
    f.subscription.replyExternal.mockRejectedValueOnce(
      new SpaceServiceError("REPLY_NOT_ALLOWED", "Replying is disabled for this subscription or source"),
    );
    expect(await f.call("reply_external", { eventId: "evt_1", text: "x" }, "lead")).toMatchObject({
      status: "failed",
      failure: { code: "REPLY_NOT_ALLOWED", message: "Replying is disabled for this subscription or source" },
    });
    const bare = setup(headers, { members });
    expect(await bare.call("reply_external", { eventId: "evt_1", text: "x" }, "lead")).toMatchObject({
      status: "failed",
      failure: { message: expect.stringContaining("没有订阅模块") },
    });
    await f.dispose();
    await bare.dispose();
  });

  it("stores a proposal for the caller's Space", async () => {
    const f = setup(headers, { members, withSubscription: true });
    const result = await f.call(
      "propose_subscription",
      { source: "github", name: "PRs", filter: { repo: "a/b" }, replyAllowed: true, reason: "watch PRs" },
      "lead",
    );
    expect(output(result)).toEqual({ proposalId: "prp_1", status: "pending", source: "github" });
    expect(f.subscription.propose).toHaveBeenCalledWith("spc_a", {
      source: "github",
      name: "PRs",
      filter: { repo: "a/b" },
      replyAllowed: true,
      reason: "watch PRs",
    });
    expect(
      (await f.call("propose_subscription", { source: "github", reason: "r", filter: [1] }, "lead")).failure?.code,
    ).toBe("INVALID_ARGUMENT");
    const bare = setup(headers, { members });
    expect((await bare.call("propose_subscription", { source: "github", reason: "r" }, "lead")).status).toBe("failed");
    await f.dispose();
    await bare.dispose();
  });
});

describe("session_history follows ownership, not the Space", () => {
  const names = (writes: Array<{ tools?: Array<{ name: string }> }>) => writes[0]!.tools!.map((t) => t.name).sort();

  it("a plain session of an Agent gets only the history tool; a base session gets nothing", async () => {
    const f = setup({ ...headers, direct: {} }, { owners: { direct: "agt_x" }, withTranscript: true });
    expect(names(await f.render("direct"))).toEqual([HISTORY_TOOL_NAME]);
    expect(names(await f.render("plain"))).toEqual([]);
    expect(f.service.planFor("direct").active).toBe(false);
    await f.dispose();
  });

  it("a Worker session that belongs to an Agent has its Space tools plus the history tool; archiving keeps both", async () => {
    const f = setup(headers, { owners: { member: "agt_worker", lead: "agt_lead" }, withTranscript: true });
    expect(names(await f.render("member"))).toEqual(
      ["board_read", "board_update", "message_agents", HISTORY_TOOL_NAME].sort(),
    );
    f.infos.member = { ...f.infos.member!, archived: true };
    expect(names(await f.render("member"))).toEqual(["board_read", "board_update", "message_agents", HISTORY_TOOL_NAME].sort());
    await f.dispose();
  });

  it("runs for an owned session, passing only the session id, and refuses a base session", async () => {
    const f = setup({ ...headers, direct: {} }, { owners: { direct: "agt_x" }, withTranscript: true });
    const result = await f.call(HISTORY_TOOL_NAME, { query: "build" }, "direct");
    expect(result.status).toBe("completed");
    expect(f.transcript.queryOwnSessions).toHaveBeenCalledWith("direct", { query: "build" });
    const base = await f.call(HISTORY_TOOL_NAME, {}, "plain");
    expect(base).toMatchObject({ status: "failed", failure: { code: "NOT_MEMBER" } });
    expect(f.transcript.queryOwnSessions).toHaveBeenCalledTimes(1);
    await f.dispose();
  });

  it("explains when the session record service is not there", async () => {
    const f = setup({ ...headers, direct: {} }, { owners: { direct: "agt_x" } });
    expect(await f.call(HISTORY_TOOL_NAME, {}, "direct")).toMatchObject({
      status: "failed",
      failure: { message: expect.stringContaining("不可用") },
    });
    await f.dispose();
  });
});

describe("board notices in the conversation (V1-05 section 5)", () => {
  const supplementsOf = async (f: ReturnType<typeof setup>, id: string) =>
    ((await f.render(id)).at(-1)!.supplements ?? []).filter((s) => s.id === "space-board");

  it("adds nothing before the first notice, then the current notices with member names", async () => {
    const f = setup(headers, { members });
    expect(await supplementsOf(f, "member")).toEqual([]);
    await f.call("board_update", { op: "post_notice", text: "Freeze main" }, "lead");
    await f.call("board_update", { op: "post_notice", text: "Found a flaky test" }, "member");
    const [supplement] = await supplementsOf(f, "member");
    expect(supplement!.text).toContain("N1");
    expect(supplement!.text).toContain("协调 Agent");
    expect(supplement!.text).toContain("Freeze main");
    expect(supplement!.text).toContain("Coder");
    expect(supplement!.text).toContain("board_read");
    // The coordinator sees the same set.
    expect((await supplementsOf(f, "lead"))[0]!.text).toBe(supplement!.text);
    await f.dispose();
  });

  it("repeats the identical text while nothing changed, so the engine adds nothing; task changes do not count", async () => {
    const f = setup(headers, { members });
    await f.call("board_update", { op: "post_notice", text: "hello" }, "lead");
    const first = (await supplementsOf(f, "member"))[0]!.text;
    await f.call("assign_task", { to: "agt_worker", title: "t", detail: "d" }, "lead");
    await f.call("board_update", { op: "update_task", taskId: "T1", status: "done" }, "member");
    expect((await supplementsOf(f, "member"))[0]!.text).toBe(first);
    await f.call("board_update", { op: "post_notice", text: "second" }, "lead");
    const changed = (await supplementsOf(f, "member"))[0]!.text;
    expect(changed).not.toBe(first);
    expect(changed).toContain("second");
    await f.dispose();
  });

  it("reads the board file once per Space and then only memory, however many requests come", async () => {
    const f = setup(headers, { members });
    await f.call("board_update", { op: "post_notice", text: "x" }, "lead");
    const reads = f.board.calls.read;
    for (let i = 0; i < 50; i++) await f.render(i % 2 ? "member" : "lead");
    expect(f.board.calls.read - reads).toBe(1);
    expect(f.board.calls.digest).toBeGreaterThanOrEqual(50);
    await f.dispose();
  });

  it("keeps only the newest 20 in the input and tells the model that older ones are on the board", async () => {
    const f = setup(headers, { members });
    for (let i = 1; i <= 21; i++)
      await f.call("board_update", { op: "post_notice", text: `notice number ${i}` }, "lead");
    const text = (await supplementsOf(f, "member"))[0]!.text;
    expect(text).not.toContain("notice number 1\n");
    expect(text).not.toMatch(/notice number 1$/m);
    expect(text).toContain("notice number 2");
    expect(text).toContain("notice number 21");
    expect(text.split("\n").filter((line) => line.startsWith("- N"))).toHaveLength(20);
    await f.dispose();
  });

  it("says the notices are gone once the last one is withdrawn, instead of staying silent", async () => {
    const f = setup(headers, { members });
    await f.call("board_update", { op: "post_notice", text: "temporary" }, "lead");
    await supplementsOf(f, "member");
    await f.call("board_update", { op: "withdraw_notice", noticeId: "N1" }, "lead");
    const [supplement] = await supplementsOf(f, "member");
    expect(supplement!.text).toContain("没有有效的通知");
    await f.dispose();
  });

  it("does not add the board to an archived Space, nor to ordinary sessions", async () => {
    const f = setup(headers, { members });
    await f.call("board_update", { op: "post_notice", text: "x" }, "lead");
    f.infos.member = { ...f.infos.member!, archived: true };
    expect(await supplementsOf(f, "member")).toEqual([]);
    expect(await f.render("plain")).toEqual([{ tools: [] }]);
    await f.dispose();
  });

  it("puts the latest notices back after compaction, and appends nothing for an unchanged set", async () => {
    // Mimic what the context engine does with a source's supplements: put each (an unchanged text writes nothing), refresh, read back.
    const registry = createCoreCodecRegistry();
    codecs.forEach((codec) => {
      registry.register(codec);
    });
    const journal = new SessionJournal({ registry, seed: [] });
    const session: ContextSession = {
      header: { sessionId: "member" },
      journal,
      get lastSeq() {
        return journal.lastSeq;
      },
      append: async (value) => journal.append(value),
      flush: async () => {},
    };
    const user = (id: string) =>
      session.append({
        type: "user/message",
        eventVersion: 1,
        source: { ownerPluginId: "@actspace/core" },
        data: { messageId: id, content: id },
        surface: { kind: "append" },
      });
    const f = setup(headers, { members });
    const store = new ContextSupplements(session);
    const owners = new Set([TOOL_SPACE_PLUGIN_ID]);
    const request = {
      sessionId: "member",
      turnId: "t",
      stepId: "s",
      requestId: "r",
      routeId: "r",
      model: "m",
      options: {},
    };
    const turn = async () => {
      for (const supplement of await supplementsOf(f, "member"))
        await store.put({
          op: "add",
          owner: TOOL_SPACE_PLUGIN_ID,
          id: supplement.id,
          text: supplement.text,
          lifetime: "persistent",
          afterEventSeq: store.tailAnchor(),
        });
      await store.refresh(owners);
      return store
        .get(request, owners)
        .filter((s) => s.id === "space-board")
        .map((s) => s.text);
    };
    const appended = () => session.journal.events.filter((event) => event.type === SUPPLEMENT_EVENT).length;
    await user("one");
    await f.call("board_update", { op: "post_notice", text: "Freeze main" }, "lead");
    const [first] = await turn();
    expect(first).toContain("Freeze main");
    const count = appended();
    // The next request, nothing changed: the same text, and no new supplement event.
    expect(await turn()).toEqual([first]);
    expect(appended()).toBe(count);
    await user("two");
    await f.call("board_update", { op: "post_notice", text: "Second notice" }, "lead");
    const both = await turn();
    // Before compaction the older version stays where it was said; the newer one follows it.
    expect(both).toHaveLength(2);
    const second = both[1]!;
    expect(second).toContain("Second notice");
    expect(appended()).toBe(count + 1);
    // Compaction replaces the surface; the latest notices are mounted again, only once.
    const transaction = createCompactionTransaction({
      surface: session.journal.surface,
      start: 0,
      end: session.journal.surface.entries.length,
      summary: { kind: "user", messageId: "summary", content: "summary" },
      compactionId: "c",
      contributorIds: [],
      summaryDigest: "digest",
      replacedTokens: { conversation: 0, summarizedConversation: 0 },
      estimatorVersion: "test",
    });
    (session.journal as SessionJournal).appendMany(transaction);
    const afterCompaction = await turn();
    expect(afterCompaction).toEqual([second]);
    expect(afterCompaction[0]).toContain("Freeze main");
    const settled = session.lastSeq;
    expect(await turn()).toEqual([second]);
    expect(session.lastSeq).toBe(settled);
    await f.dispose();
  });
});

describe("two installed copies", () => {
  it("keep their own notice caches, boards and loaded-space records", async () => {
    const one = setup(headers, { members }),
      two = setup(headers, { members });
    await one.call("board_update", { op: "post_notice", text: "only in one" }, "lead");
    const [seen] = ((await one.render("member")).at(-1)!.supplements ?? []).filter((s) => s.id === "space-board");
    expect(seen!.text).toContain("only in one");
    expect(((await two.render("member")).at(-1)!.supplements ?? []).filter((s) => s.id === "space-board")).toEqual([]);
    expect(two.board.calls.read).toBe(1);
    expect(one.board.calls.read).toBe(1);
    await one.dispose();
    await two.dispose();
  });

  it("source instances do not share state either", async () => {
    const f = setup(headers, { members });
    const a = createSpaceSource(f.service, f.spaces, f.board.service),
      b = createSpaceSource(f.service, f.spaces, f.board.service);
    await f.call("board_update", { op: "post_notice", text: "x" }, "lead");
    const read = async (source: typeof a) => {
      const writes: unknown[] = [];
      await source.get({ request: { sessionId: "member" }, content: { tools: [] } } as never, (c) => writes.push(c));
      return writes;
    };
    const before = f.board.calls.read;
    await read(a);
    await read(b);
    expect(f.board.calls.read - before).toBe(2);
    await f.dispose();
  });
});
