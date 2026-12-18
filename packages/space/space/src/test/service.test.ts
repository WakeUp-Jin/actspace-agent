import { setup } from "./peer-fixture.js";
import { readFile, stat, writeFile } from "node:fs/promises";
import { homePath } from "@actspace/shared";
import { MainAgentInbox } from "@actspace/agent";
import { TaskLedger } from "@actspace/agent-service";
import { commitWorktree, ensureRepo, headOf, mergeEdit, recordedMainHead, runGit, startEdit, verifyMain } from "@actspace/harness-repo";
import { describe, expect, it, vi } from "vitest";
import { begin, coreEvent, finish, fixture, fakeSession, event } from "./helpers.js";

describe("Space membership and durable messages", () => {
  it("commits local guidance before private evolution, promotion and deletion without including user edits", async () => {
    const f = await fixture();
    const { repo, head: initial } = await ensureRepo(f.root);
    await writeFile(`${repo}/user-note.txt`, "user draft");
    await runGit(repo, ["add", "--", "user-note.txt"]);
    const local = await f.service.addMember(f.detail.space.id, {
      addedBy: "coordinator", create: { name: "Tester", guidance: "Test changes" },
    });
    const path = `agents/${local.agent.id}/context/system.md`;
    const created = await headOf(repo);
    expect(created).not.toBe(initial);
    expect(await recordedMainHead(f.root)).toBe(created);
    expect((await runGit(repo, ["show", `main:${path}`])).stdout).toBe("---\nmode: append\n---\nTest changes");
    expect((await runGit(repo, ["diff", "--cached", "--name-only"])).stdout.trim()).toBe("user-note.txt");
    await expect(verifyMain(f.root)).rejects.toThrow("user-note.txt");
    // Keep the user's draft on its own branch. A direct user commit on main must block evolution.
    await runGit(repo, ["switch", "-c", "user-draft"]);
    await runGit(repo, ["commit", "-m", "user note"]);
    await runGit(repo, ["switch", "main"]);
    expect(await verifyMain(f.root)).toBe(created);
    const edit = (await startEdit(f.root, { name: "private-text", purpose: "private text", sessionId: local.member.sessionId, agentId: local.agent.id })).record;
    await writeFile(`${edit.worktree}/${path}`, "---\nmode: append\n---\nTest changes\nprivate improvement");
    await commitWorktree(edit, "private improvement");
    const merged = await mergeEdit(f.root, edit, { kind: "修改", bundle: "agent-context", summary: "private improvement", changes: ["private text"], verification: ["test"] });
    expect(merged).toMatchObject({ status: "merged", commit: await verifyMain(f.root) });
    expect((await runGit(repo, ["show", `main:${path}`])).stdout).toContain("private improvement");
    await f.roster.promote(local.agent.id);
    expect((await runGit(repo, ["status", "--porcelain"])).stdout).toBe("");
    await f.roster.delete(local.agent.id);
    expect(await verifyMain(f.root)).toBe(await headOf(repo));
    expect((await runGit(repo, ["ls-tree", "-r", "--name-only", "main", `agents/${local.agent.id}`, "user-note.txt"])).stdout).toBe("");
    expect((await runGit(repo, ["show", "user-draft:user-note.txt"])).stdout).toBe("user draft");
    expect((await runGit(repo, ["status", "--porcelain"])).stdout).toBe("");
  });
  it("creates a base coordinator and owned Worker sessions in the Space workspace", async () => {
    const f = await fixture(),
      s = f.detail.space;
    expect(f.runtime.create).toHaveBeenNthCalledWith(1, "/work", { space: { spaceId: s.id, role: "coordinator" } });
    expect(f.runtime.create).toHaveBeenNthCalledWith(2, "/work", {
      agentId: f.agent.id,
      space: { spaceId: s.id, role: "worker" },
    });
    expect(s.coordinator.sessionId).not.toBe(s.members[0].sessionId);
    expect(JSON.parse(await readFile(homePath(f.root, "spaces", s.id, "space.json"), "utf8"))).toMatchObject({
      schemaVersion: 1,
      name: "Build",
    });
    const metadata = await stat(homePath(f.root, "spaces", s.id, "space.json"));
    expect(metadata.isFile()).toBe(true);
    if (process.platform !== "win32") expect(metadata.mode & 0o777).toBe(0o600);
    expect(f.service.sessionContext(s.members[0].sessionId)?.self.agentId).toBe(f.agent.id);
    const other = await f.roster.create({ name: "Other" });
    await f.service.addMember(s.id, { agentId: other.id, addedBy: "user" });
    expect((await f.service.get(s.id))?.members).toHaveLength(2);
  });
  it("opens a cold Worker, leaves model selection to the scheduler, persists and wakes; a busy Worker stays in its Run", async () => {
    const f = await fixture(),
      s = f.detail.space,
      id = s.members[0].sessionId;
    f.cold.add(id);
    const request = {
      kind: "agent" as const,
      spaceId: s.id,
      from: { kind: "coordinator" as const },
      to: [{ kind: "agent" as const, agentId: f.agent.id }],
      text: "do this <carefully>",
    };
    await f.service.deliver(request);
    expect(f.opened).toEqual([id]);
    expect(f.models.has(id)).toBe(false);
    expect(f.runs.get(id)).toBe(1);
    const inbox = new MainAgentInbox(f.handles.get(id)!.session);
    expect(inbox.pending()[0]).toMatchObject({
      source: "agent_message",
      senderId: "main",
      content: '<agent_message from="协调 Agent" role="coordinator">\ndo this &lt;carefully&gt;\n</agent_message>',
    });
    f.running.add(id);
    await f.service.deliver({ ...request, text: "also this" });
    expect(f.runs.get(id)).toBe(1);
    expect(await inbox.claim()).toHaveLength(2);
    expect((await f.service.messages(s.id)).entries).toHaveLength(2);
    const disk = await readFile(homePath(f.root, "spaces", s.id, "messages.jsonl"), "utf8");
    expect(disk).not.toContain('"text":');
    expect(disk).not.toContain('"body":');
    expect((await f.service.messages(s.id, { limit: 1 })).nextBefore).toBe(2);
  });
  it("deduplicates external events across retries, restart, and a crash after inbox commit", async () => {
    const f = await fixture(),
      s = f.detail.space;
    const request = {
      kind: "external" as const,
      spaceId: s.id,
      source: "mail",
      subscriptionId: "sub",
      subscriptionName: "Inbox",
      text: "<external_event>wrapped once</external_event>",
      event: {
        id: "event-1",
        at: new Date().toISOString(),
        text: "raw",
        sender: { id: "one" },
        subscriptionIds: ["sub"],
        replyTarget: null,
      },
    };
    const [one, two] = await Promise.all([f.service.deliver(request), f.service.deliver(request)]);
    expect(two).toEqual(one);
    const next = await f.reopen();
    expect(await next.deliver(request)).toEqual(one);
    const session = f.handles.get(s.coordinator.sessionId)!.session;
    expect(new MainAgentInbox(session).pending()).toHaveLength(1);
    expect(new MainAgentInbox(session).pending()[0].content).toBe(request.text);
    await next.dispose();
    // Simulate the index append being lost after a durable inbox enqueue.
    await writeFile(homePath(f.root, "spaces", s.id, "messages.jsonl"), "");
    const recovered = await f.reopen();
    expect(await recovered.deliver(request)).toEqual(one);
    expect(new MainAgentInbox(session).pending()).toHaveLength(1);
    expect((await recovered.messages(s.id)).entries).toHaveLength(1);
  });
  it("flushes an enqueue again when retrying after a durability failure", async () => {
    const f = await fixture(),
      s = f.detail.space,
      session = f.handles.get(s.coordinator.sessionId)!.session;
    vi.mocked(session.flush).mockRejectedValueOnce(new Error("disk temporarily unavailable"));
    const request = {
      kind: "external" as const,
      spaceId: s.id,
      source: "mail",
      subscriptionId: "sub",
      subscriptionName: "Inbox",
      text: "wrapped",
      event: {
        id: "retry",
        at: new Date().toISOString(),
        text: "raw",
        sender: { id: "one" },
        subscriptionIds: ["sub"],
        replyTarget: null,
      },
    };
    await expect(f.service.deliver(request)).rejects.toMatchObject({ code: "DELIVERY_FAILED" });
    await f.service.deliver(request);
    expect(session.flush).toHaveBeenCalledTimes(2);
    expect(new MainAgentInbox(session).pending()).toHaveLength(1);
    expect((await f.service.messages(s.id)).entries).toHaveLength(1);
  });
  it("creates local guidance, suggests keeping once durably, archives and restores, then retires sessions on delete", async () => {
    const f = await fixture(),
      s = f.detail.space;
    const local = await f.service.addMember(s.id, {
      addedBy: "coordinator",
      create: { name: "Tester", guidance: "Test changes" },
    });
    expect(local.agent.scope).toEqual({ space: s.id });
    expect(
      await readFile(homePath(f.root, "harnessRepo", "agents", local.agent.id, "context", "system.md"), "utf8"),
    ).toBe("---\nmode: append\n---\nTest changes");
    const changes: string[] = [];
    f.service.observe(s.id, (e) => changes.push(e.type));
    expect(await f.service.suggestKeep(s.id, local.agent.id)).toBe(true);
    expect(await f.service.suggestKeep(s.id, local.agent.id)).toBe(false);
    expect(changes.filter((t) => t === "keep-suggested")).toHaveLength(1);
    await f.service.archive(s.id);
    expect((await f.service.get(s.id))?.members.every((m) => m.status === "halted")).toBe(true);
    const calls = vi.mocked(f.runtime.wakeSession).mock.calls.length;
    await expect(
      f.service.deliver({
        kind: "agent",
        spaceId: s.id,
        from: { kind: "coordinator" },
        to: [{ kind: "agent", agentId: f.agent.id }],
        text: "blocked",
      }),
    ).rejects.toMatchObject({ code: "ARCHIVED" });
    expect(vi.mocked(f.runtime.wakeSession).mock.calls.length).toBe(calls);
    await f.service.restore(s.id);
    expect(f.holds.size).toBe(0);
    await f.service.delete(s.id);
    expect(await f.service.get(s.id)).toBeNull();
    expect(await f.roster.get(local.agent.id)).toBeNull();
    expect(await f.roster.get(f.agent.id)).not.toBeNull();
    expect(f.archived).toEqual(new Set([s.coordinator.sessionId, s.members[0].sessionId, local.member.sessionId]));
    expect(f.holds.size).toBe(3);
    expect(f.handles.size).toBe(3);
  });
  it("does not hold the Space queue while joining aborted tools during archive or removal", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    vi.mocked(f.runtime.stop).mockImplementation(async () => {
      await expect(
        f.service.deliver({
          kind: "agent",
          spaceId: id,
          from: { kind: "coordinator" },
          to: [{ kind: "coordinator" }],
          text: "queued tool",
        }),
      ).rejects.toMatchObject({ code: "ARCHIVED" });
    });
    await f.service.archive(id);
    await f.service.restore(id);
    vi.mocked(f.runtime.stop).mockImplementation(async () => {
      await f.service.update(id, { instructions: "tool shutdown completed" });
    });
    await f.service.removeMember(id, f.agent.id);
    expect((await f.service.get(id))?.space.instructions).toBe("tool shutdown completed");
    expect(f.holds.has(f.detail.space.members[0].sessionId)).toBe(true);
  });
  it("rejects a relative workDir on create and update, but accepts absolute paths and null", async () => {
    const f = await fixture(),
      previous = f.handles.size;
    await expect(f.service.create({ name: "Rel", workDir: "jink-test" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(f.handles.size).toBe(previous);
    await expect(f.service.update(f.detail.space.id, { workDir: "new-project" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(f.service.update(f.detail.space.id, { workDir: "/abs/dir" })).resolves.toMatchObject({ workDir: "/abs/dir" });
    await expect(f.service.update(f.detail.space.id, { workDir: null })).resolves.not.toHaveProperty("workDir", "/abs/dir");
  });
  it("validates before session creation and retires partially created sessions and local Agents", async () => {
    const f = await fixture(),
      previous = f.handles.size;
    await expect(f.service.create({ name: "Invalid", avatar: -1 })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(f.handles.size).toBe(previous);
    const create = f.runtime.create;
    vi.mocked(create)
      .mockImplementationOnce(async (_cwd, ownership) => {
        const id = "partial-coordinator";
        f.handles.set(id, fakeSession(id, ownership));
        return id;
      })
      .mockRejectedValueOnce(new Error("session create failed"));
    await expect(f.service.create({ name: "Failed", memberAgentIds: [f.agent.id] })).rejects.toThrow(
      "session create failed",
    );
    expect(f.holds.has("partial-coordinator")).toBe(true);
    expect(f.archived.has("partial-coordinator")).toBe(true);
    expect(await f.service.list()).toHaveLength(1);
    const before = await f.roster.list({ scope: "all" });
    vi.mocked(create).mockRejectedValueOnce(new Error("session create failed"));
    await expect(
      f.service.addMember(f.detail.space.id, {
        addedBy: "coordinator",
        create: { name: "Failed local", guidance: "test" },
      }),
    ).rejects.toThrow("session create failed");
    expect(await f.roster.list({ scope: "all" })).toEqual(before);
  });
  it("propagates subscription lifecycle and drains in-flight delivery outside the Space queue", async () => {
    const subscriptions = {
      setSpaceArchived: vi.fn(async () => {}),
      forgetSpace: vi.fn(async () => {}),
      observe: vi.fn(() => () => {}),
      listProposals: vi.fn(async () => []),
    };
    const f = await fixture({ subscriptions: () => subscriptions }),
      id = f.detail.space.id;
    const remove = f.service.observe(id, () => {});
    expect(subscriptions.observe).toHaveBeenCalledWith(id, expect.any(Function));
    remove();
    await f.service.archive(id);
    expect(subscriptions.setSpaceArchived).toHaveBeenLastCalledWith(id, true);
    await f.service.restore(id);
    expect(subscriptions.setSpaceArchived).toHaveBeenLastCalledWith(id, false);
    subscriptions.forgetSpace.mockImplementation(async () => {
      await expect(
        f.service.deliver({
          kind: "agent",
          spaceId: id,
          from: { kind: "coordinator" },
          to: [{ kind: "coordinator" }],
          text: "in flight",
        }),
      ).rejects.toMatchObject({ code: "ARCHIVED" });
      await expect(f.service.restore(id)).rejects.toMatchObject({ code: "CONFLICT" });
      const writes = subscriptions.setSpaceArchived.mock.calls.length;
      await expect(f.service.archive(id)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(subscriptions.setSpaceArchived).toHaveBeenCalledTimes(writes);
    });
    await f.service.delete(id);
    expect(subscriptions.forgetSpace).toHaveBeenCalledOnce();
  });
  it.each(["before", "after"])("restores the actual proposal count when deletion fails %s publication", async when => {
    let published = false;
    const subscriptions = {
      setSpaceArchived: vi.fn(async () => {}),
      forgetSpace: async () => {
        published = when === "after";
        throw Error(published ? "event unlink denied" : "publication denied");
      },
      observe: vi.fn(() => () => {}),
      listProposals: async (spaceId: string) => published ? [] : [{
        id: "prp_one", source: "webhook", reason: "test", spaceId, proposedAt: new Date().toISOString(), status: "pending" as const,
      }],
    };
    const f = await fixture({ subscriptions: () => subscriptions });
    const id = f.detail.space.id;
    expect((await f.service.list())[0]?.awaitingDecision).toBe(1);
    await expect(f.service.delete(id)).rejects.toThrow(/denied/);
    await f.service.restore(id);
    expect((await f.service.list())[0]?.awaitingDecision).toBe(published ? 0 : 1);
  });
  it("rejects strangers and resumes mutations after a rejected operation", async () => {
    const f = await fixture(),
      id = f.detail.space.id;
    await expect(
      f.service.deliver({
        kind: "agent",
        spaceId: id,
        from: { kind: "agent", agentId: "agt_other" },
        to: [{ kind: "coordinator" }],
        text: "bad",
      }),
    ).rejects.toMatchObject({ code: "NOT_MEMBER" });
    expect((await f.service.update(id, { name: "Renamed" })).name).toBe("Renamed");
  });
});

describe("Worker lifecycle", () => {
  it("reports all seven member states and clears viewed results", async () => {
    const f = await fixture(),
      s = f.detail.space,
      id = s.members[0].sessionId,
      session = f.handles.get(id)!.session;
    const status = async () => (await f.service.get(s.id))!.members[0];
    expect(await status()).toMatchObject({ status: "idle" });
    let run = await begin(session);
    await f.service.sessionChanged(id);
    expect(await status()).toMatchObject({ status: "working" });
    await session.append(
      coreEvent("permission/asked", {
        requestId: "state-req",
        agentRunId: run,
        requestedAt: new Date().toISOString(),
      } as never),
    );
    await f.service.sessionChanged(id);
    expect(await status()).toMatchObject({ status: "awaiting-decision" });
    expect(await f.service.previewArchive(s.id)).toEqual({ runningMembers: 1 });
    await session.append(
      coreEvent("permission/decided", { requestId: "state-req", kind: "once", decidedAt: new Date().toISOString() }),
    );
    await finish(session, run, "completed");
    await f.service.sessionChanged(id);
    expect(await status()).toMatchObject({ status: "has-result" });
    await f.service.archive(s.id);
    await f.service.restore(s.id);
    expect(await status()).toMatchObject({ status: "has-result" });
    f.service.markViewed(s.id, id);
    await vi.waitFor(async () => expect(await status()).toMatchObject({ status: "idle" }));
    run = await begin(session);
    await finish(session, run, "failed");
    await f.service.sessionChanged(id);
    expect(await status()).toMatchObject({ status: "error" });
    run = await begin(session);
    await finish(session, run, "cancelled");
    await event(session, "plugin/actspace.agent-service/queue", { sessionId: id, op: "pause" });
    await new MainAgentInbox(session).enqueue("unread", undefined, { source: "agent_message", senderId: "main" });
    await f.service.sessionChanged(id);
    expect(await status()).toMatchObject({ status: "stopped", pendingInbox: 1 });
    await f.service.archive(s.id);
    expect(await status()).toMatchObject({ status: "halted" });
  });
  it.each([
    ["completed", "completed", "done"],
    ["failed", "failed", "failed"],
    ["failed", "step-limit", "step-limit"],
    ["cancelled", "aborted", "stopped"],
    ["interrupted", "interrupted", "interrupted"],
  ])("notifies once for %s / %s", async (outcome, reason, expected) => {
    const f = await fixture(),
      s = f.detail.space,
      session = f.handles.get(s.members[0].sessionId)!.session;
    const run = await begin(session);
    await f.service.sessionChanged(session.header.sessionId);
    await finish(session, run, outcome, { reason, finalText: "x".repeat(2200) });
    await Promise.all([
      f.service.sessionChanged(session.header.sessionId),
      f.service.sessionChanged(session.header.sessionId),
    ]);
    const entries = (await f.service.messages(s.id)).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "result", outcome: expected });
    // 动态预览取成员最后的回复，不带「成员 X 做完了一轮」的模板头。
    expect(entries[0].preview).toMatch(/^x+$/);
    const notice = String(new MainAgentInbox(f.handles.get(s.coordinator.sessionId)!.session).pending()[0].content);
    expect(notice).toContain("回复已截断");
    expect(notice).toContain("/transcripts/");
  });
  it("does not lose consecutive Run completions while the session observer is delayed", async () => {
    const f = await fixture(),
      s = f.detail.space,
      session = f.handles.get(s.members[0].sessionId)!.session;
    const first = await begin(session);
    await finish(session, first, "completed", { reason: "completed", finalText: "first result" });
    const second = await begin(session);
    await finish(session, second, "failed", { reason: "failed", finalText: "second result" });
    await Promise.all([
      f.service.sessionChanged(session.header.sessionId),
      f.service.sessionChanged(session.header.sessionId),
    ]);
    expect((await f.service.messages(s.id)).entries.map((e) => e.outcome)).toEqual(["done", "failed"]);
    expect(new MainAgentInbox(f.handles.get(s.coordinator.sessionId)!.session).pending()).toHaveLength(2);
    await f.service.sessionChanged(session.header.sessionId);
    expect((await f.service.messages(s.id)).entries).toHaveLength(2);
  });
  it("does not notify for a user-started Run, even when mail arrives mid-Run", async () => {
    const f = await fixture(),
      s = f.detail.space,
      session = f.handles.get(s.members[0].sessionId)!.session;
    const run = await begin(session, false);
    await finish(session, run, "completed");
    await f.service.sessionChanged(session.header.sessionId);
    expect((await f.service.messages(s.id)).entries).toHaveLength(0);
  });
  it("notifies after ten minutes of approval, once; clears waits when decided", async () => {
    const f = await fixture();
    vi.useFakeTimers();
    const s = f.detail.space,
      session = f.handles.get(s.members[0].sessionId)!.session,
      runId = await begin(session);
    await session.append(
      coreEvent("permission/asked", {
        requestId: "req",
        agentRunId: runId,
        requestedAt: new Date().toISOString(),
      } as never),
    );
    await f.service.sessionChanged(session.header.sessionId);
    await vi.advanceTimersByTimeAsync(599_999);
    expect((await f.service.messages(s.id)).entries).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(async () => expect((await f.service.messages(s.id)).entries).toHaveLength(1));
    await f.service.sessionChanged(session.header.sessionId);
    await vi.advanceTimersByTimeAsync(600_000);
    expect((await f.service.messages(s.id)).entries[0].outcome).toBe("approval-wait");
    await session.append(
      coreEvent("permission/decided", { requestId: "req", kind: "once", decidedAt: new Date().toISOString() }),
    );
    await f.service.sessionChanged(session.header.sessionId);
    expect((await f.service.messages(s.id)).entries).toHaveLength(1);
  });
  it("admits only durably bound visiting workers on submit and reopen", async () => {
    const f = await setup();
    const binding = { memberId:"member", ownerHostId:"h1", hostId:"owner", agentId:"agt_main", spaceId:"remote", pairingId:"pair" };
    vi.spyOn(f.calls,"admit").mockImplementation((b, id) => b === binding && id === "bound");
    for (const service of [f.service, await f.reopen()]) {
      const ref = { spaceId: "remote", role: "worker", binding } as const;
      expect(await service.admission("bound", ref)).toEqual({ ok: true });
      expect(await service.admission("forged", ref)).toMatchObject({ ok: false });
      expect(await service.admission("bound", { ...ref, role: "coordinator" })).toMatchObject({ ok: false });
      expect(await service.admission("bound", { ...ref, spaceId: "different" })).toMatchObject({ ok: false });
    }
  });

  it("keeps one interruption result when the continuation finishes before the coordinator reads it", async () => {
    const f = await fixture();
    const space = f.detail.space, sessionId = space.members[0].sessionId;
    const session = f.handles.get(sessionId)!.session;
    let runId = await begin(session);
    await finish(session, runId, "interrupted", { reason: "interrupted" });
    await f.service.recoverMember(session);
    for (let attempt = 1; attempt <= 2; attempt++) {
      const taskId = "resume-" + attempt;
      await event(session, "plugin/actspace.agent-service/task", { sessionId, taskId, runId, op: "restart",
        continuationOf: "previous", submissionId: "restart:" + runId, messageId: "notice:" + runId, attempt });
      runId = crypto.randomUUID();
      await event(session, "plugin/actspace.agent-service/run", { sessionId, runId, taskId, op: "start" });
      await finish(session, runId, attempt === 1 ? "interrupted" : "completed");
      await f.service.sessionChanged(sessionId);
    }
    expect((await f.service.messages(space.id)).entries.filter(e => e.kind === "result").map(e => e.outcome)).toEqual(["interrupted", "done"]);
    expect(vi.mocked(f.runtime.wakeSession).mock.calls.every(([, options]) => !options?.resumePaused)).toBe(true);
  });

  it.each(["completed", "failed", "cancelled"] as const)("delivers %s exactly once after the coordinator read the interruption", async outcome => {
    const f = await fixture();
    const space = f.detail.space, id = space.members[0].sessionId;
    const session = f.handles.get(id)!.session;
    const inbox = new MainAgentInbox(f.handles.get(space.coordinator.sessionId)!.session);
    const ledger = await TaskLedger.open(session);
    const harness = { harnessId: "main", generationId: "g", revision: 1 };
    const task = await ledger.submit("first", { kind: "background-wake" });
    await ledger.start(task.task.taskId, "first-run", harness, {});
    await ledger.finish("first-run", "interrupted");
    await f.service.recoverMember(session);
    const [notice] = await inbox.claim();
    expect(String(notice.content)).toContain("被打断");
    await f.service.recoverMember(session);
    expect(inbox.pending()).toEqual([]);
    await ledger.restart();
    await ledger.start(ledger.snapshot().queue[0], "second-run", harness, {});
    await ledger.finish("second-run", outcome, { finalText: "final-reply", error: "worker-error" });
    await Promise.all([f.service.sessionChanged(id), f.service.sessionChanged(id)]);
    const expected = outcome === "completed" ? "done" : outcome === "cancelled" ? "stopped" : "failed";
    expect((await f.service.messages(space.id)).entries.map(entry => entry.outcome)).toEqual(["interrupted", expected]);
    const result = await inbox.claim();
    expect(result).toHaveLength(1);
    expect(String(result[0].content)).toContain("final-reply");
    if (outcome === "failed") expect(String(result[0].content)).toContain("worker-error");
    expect(vi.mocked(f.runtime.wakeSession).mock.calls.every(([, options]) => options?.resumePaused === false)).toBe(true);
  });

  it("lets the scheduler find unread mail and reports interrupted members exactly once", async () => {
    const f = await fixture(),
      s = f.detail.space,
      session = f.handles.get(s.members[0].sessionId)!.session;
    await begin(session);
    await new MainAgentInbox(session).enqueue("mail", undefined, { source: "agent_message", senderId: "main" });
    const next = await f.reopen();
    await next.start();
    expect(f.runtime.wakePendingSessions).not.toHaveBeenCalled();
    vi.mocked(f.runtime.wakeSession).mockClear();
    await next.recoverMember(session);
    await next.recoverMember(session);
    expect(vi.mocked(f.runtime.wakeSession).mock.calls.map(([id, options]) => [id, options?.resumePaused]))
      .toEqual([[s.coordinator.sessionId, false], [s.coordinator.sessionId, false]]);
    expect((await next.messages(s.id)).entries.filter((e) => e.outcome === "interrupted")).toHaveLength(1);
    expect(vi.mocked(f.runtime.wakeSession).mock.calls.map(([id]) => id)).not.toContain(session.header.sessionId);
    expect(new MainAgentInbox(session).pending()).toHaveLength(1);
  });
});
