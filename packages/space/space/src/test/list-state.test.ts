import { readFile } from "node:fs/promises";
import { homePath, type SpaceListChange, type SubscriptionChange, type SubscriptionProposal } from "@actspace/shared";
import { describe, expect, it, vi } from "vitest";
import { sessionFacts } from "../session-state.js";
import { begin, coreEvent, event, finish, fixture } from "./helpers.js";

const asked = (requestId: string, runId: string) =>
  coreEvent("permission/asked", { requestId, agentRunId: runId, requestedAt: new Date().toISOString() } as never);
const decided = (requestId: string) =>
  coreEvent("permission/decided", { requestId, kind: "once", decidedAt: new Date().toISOString() });

function collect(service: { observeAll(listener: (change: SpaceListChange) => void): () => void }) {
  const changes: SpaceListChange[] = [];
  const stop = service.observeAll((change) => changes.push(change));
  const summaries = (id: string) => changes.flatMap((c) => ("summary" in c && c.summary.id === id ? [c.summary] : []));
  return { changes, stop, summaries };
}

describe("observeAll: the Space list", () => {
  it("sends added, updated (rename, archive, restore, member change) and removed, and stops after unsubscribe", async () => {
    const f = await fixture();
    const seen = collect(f.service);
    const created = await f.service.create({ name: "Second", memberAgentIds: [f.agent.id] });
    const id = created.space.id;
    expect(seen.changes).toEqual([
      { type: "added", summary: expect.objectContaining({ id, name: "Second", state: "active", memberCount: 1, awaitingDecision: 0 }) },
    ]);
    await f.service.update(id, { name: "Renamed" });
    expect(seen.changes.at(-1)).toEqual({ type: "updated", summary: expect.objectContaining({ id, name: "Renamed" }) });
    await f.service.archive(id);
    expect(seen.changes.at(-1)).toMatchObject({ type: "updated", summary: { id, state: "archived" } });
    await f.service.restore(id);
    expect(seen.changes.at(-1)).toMatchObject({ type: "updated", summary: { id, state: "active" } });
    const other = await f.roster.create({ name: "Other" });
    await f.service.addMember(id, { agentId: other.id, addedBy: "user" });
    expect(seen.changes.at(-1)).toMatchObject({ type: "updated", summary: { id, memberCount: 2 } });
    await f.service.removeMember(id, other.id);
    expect(seen.changes.at(-1)).toMatchObject({ type: "updated", summary: { id, memberCount: 1 } });
    await f.service.delete(id);
    expect(seen.changes.at(-1)).toEqual({ type: "removed", id });
    // The other Space (made by the fixture before we listened) is untouched.
    expect(seen.summaries(f.detail.space.id)).toEqual([]);
    const count = seen.changes.length;
    seen.stop();
    await f.service.update(f.detail.space.id, { name: "After" });
    expect(seen.changes).toHaveLength(count);
  });

  it("carries workDir: the Space's own, else the Host default; a settings change pushes an updated summary", async () => {
    const f = await fixture({ defaultWorkDir: "/host/default" });
    const seen = collect(f.service);
    const own = (await f.service.list()).find((x) => x.id === f.detail.space.id);
    expect(own?.workDir).toBe("/work");
    const created = await f.service.create({ name: "Plain" });
    const id = created.space.id;
    expect(seen.summaries(id).at(-1)?.workDir).toBe("/host/default");
    await f.service.update(id, { workDir: "/elsewhere" });
    expect(seen.changes.at(-1)).toMatchObject({ type: "updated", summary: { id, workDir: "/elsewhere" } });
    expect((await f.service.update(id, { workDir: null })).workDir).toBe("/host/default");
    expect(f.runtime.workspace).toHaveBeenLastCalledWith(created.space.coordinator.sessionId, "/host/default");
    expect(seen.changes.at(-1)).toMatchObject({ type: "updated", summary: { id, workDir: "/host/default" } });
  });

  it("does not create or reset to an empty workspace if the Host supplied no default", async () => {
    const f = await fixture({ defaultWorkDir: undefined });
    await expect(f.service.create({ name: "Plain" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(f.service.update(f.detail.space.id, { workDir: null })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect((await f.service.get(f.detail.space.id))?.space.workDir).toBe("/work");
    expect(f.runtime.workspace).not.toHaveBeenCalled();
  });

  it("keeps serving the other listeners when one throws", async () => {
    const f = await fixture();
    f.service.observeAll(() => {
      throw new Error("bad listener");
    });
    const seen = collect(f.service);
    await f.service.update(f.detail.space.id, { name: "Still sent" });
    expect(seen.changes).toHaveLength(1);
    expect(f.errors).toHaveLength(1);
  });
});

describe("awaitingDecision on the Space list", () => {
  it("counts every pending approval of the coordinator and the members, pushes changes, and is 0 once archived", async () => {
    const f = await fixture(),
      s = f.detail.space,
      worker = f.handles.get(s.members[0].sessionId)!.session,
      coordinator = f.handles.get(s.coordinator.sessionId)!.session;
    const seen = collect(f.service);
    const awaiting = async () => (await f.service.list()).find((x) => x.id === s.id)!.awaitingDecision;
    expect(await awaiting()).toBe(0);
    const run = await begin(worker);
    await worker.append(asked("w1", run));
    await worker.append(asked("w2", run));
    await f.service.sessionChanged(s.members[0].sessionId);
    expect(await awaiting()).toBe(2);
    expect(seen.summaries(s.id).at(-1)?.awaitingDecision).toBe(2);
    const coordinatorRun = await begin(coordinator);
    await coordinator.append(asked("c1", coordinatorRun));
    await f.service.sessionChanged(s.coordinator.sessionId);
    expect(await awaiting()).toBe(3);
    // Same count again (nothing changed): no extra push.
    const pushed = seen.changes.length;
    await f.service.sessionChanged(s.coordinator.sessionId);
    expect(seen.changes).toHaveLength(pushed);
    await worker.append(decided("w1"));
    await f.service.sessionChanged(s.members[0].sessionId);
    expect(await awaiting()).toBe(2);
    await worker.append(decided("w2"));
    await finish(worker, run, "completed");
    await f.service.sessionChanged(s.members[0].sessionId);
    expect(await awaiting()).toBe(1);
    expect(seen.summaries(s.id).at(-1)?.awaitingDecision).toBe(1);
    await f.service.archive(s.id);
    expect(await awaiting()).toBe(0);
  });

  it("counts a keep suggestion until the user keeps it, dismisses it, or the Agent leaves, and never asks again after a dismissal", async () => {
    const f = await fixture(),
      s = f.detail.space;
    const seen = collect(f.service);
    const awaiting = async () => (await f.service.list()).find((x) => x.id === s.id)!.awaitingDecision;
    const one = await f.service.addMember(s.id, { addedBy: "coordinator", create: { name: "One", guidance: "g" } });
    const two = await f.service.addMember(s.id, { addedBy: "coordinator", create: { name: "Two", guidance: "g" } });
    const three = await f.service.addMember(s.id, { addedBy: "coordinator", create: { name: "Three", guidance: "g" } });
    for (const x of [one, two, three]) await f.service.suggestKeep(s.id, x.agent.id);
    expect((await f.service.get(s.id))?.space.keepSuggested).toEqual([one.agent.id, two.agent.id, three.agent.id]);
    expect(await awaiting()).toBe(3);
    expect(seen.summaries(s.id).at(-1)?.awaitingDecision).toBe(3);
    // 不用: leaves the pending list, is remembered, and is never suggested again (also after a restart).
    await f.service.dismissKeep(s.id, one.agent.id);
    expect((await f.service.get(s.id))?.space.keepSuggested).toEqual([two.agent.id, three.agent.id]);
    expect(await awaiting()).toBe(2);
    expect(seen.summaries(s.id).at(-1)?.awaitingDecision).toBe(2);
    expect(await f.service.suggestKeep(s.id, one.agent.id)).toBe(false);
    await f.service.dismissKeep(s.id, one.agent.id);
    await f.service.dismissKeep(s.id, f.agent.id);
    expect(await awaiting()).toBe(2);
    const next = await f.reopen();
    expect(await next.suggestKeep(s.id, one.agent.id)).toBe(false);
    expect((await next.get(s.id))?.space.keepSuggested).toEqual([two.agent.id, three.agent.id]);
    // 留下: promoting clears the card.
    await f.roster.promote(two.agent.id);
    await vi.waitFor(async () => expect((await next.get(s.id))?.space.keepSuggested).toEqual([three.agent.id]));
    expect((await next.list()).find((x) => x.id === s.id)!.awaitingDecision).toBe(1);
    // The Agent is removed from the Space: the card goes too.
    await next.removeMember(s.id, three.agent.id);
    expect((await next.get(s.id))?.space.keepSuggested).toEqual([]);
    expect((await next.list()).find((x) => x.id === s.id)!.awaitingDecision).toBe(0);
    await next.archive(s.id);
    await expect(next.dismissKeep(s.id, one.agent.id)).rejects.toMatchObject({ code: "ARCHIVED" });
  });

  it("counts pending subscription proposals from the subscription service, live", async () => {
    const proposal = (id: string, status: SubscriptionProposal["status"], spaceId: string): SubscriptionProposal => ({
      id,
      spaceId,
      source: "webhook",
      reason: "r",
      proposedAt: "2026-12-04T00:00:00.000Z",
      status,
    });
    const listeners = new Set<(change: SubscriptionChange) => void>();
    let stored: SubscriptionProposal[] = [];
    const subscriptions = {
      setSpaceArchived: vi.fn(async () => {}),
      forgetSpace: vi.fn(async () => {}),
      listProposals: vi.fn(async () => stored),
      observe: vi.fn((_id: string, listener: (change: SubscriptionChange) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }),
    };
    const f = await fixture({ subscriptions: () => subscriptions }),
      s = f.detail.space;
    const seen = collect(f.service);
    const push = (p: SubscriptionProposal) => {
      for (const l of listeners) l({ type: "proposed", proposal: p });
    };
    const awaiting = async () => (await f.service.list()).find((x) => x.id === s.id)!.awaitingDecision;
    expect(await awaiting()).toBe(0);
    push(proposal("p1", "pending", s.id));
    push(proposal("p2", "pending", s.id));
    expect(await awaiting()).toBe(2);
    expect(seen.summaries(s.id).at(-1)?.awaitingDecision).toBe(2);
    push(proposal("p1", "approved", s.id));
    expect(await awaiting()).toBe(1);
    push(proposal("p2", "rejected", s.id));
    expect(seen.summaries(s.id).at(-1)?.awaitingDecision).toBe(0);
    // One relay per Space, however often the list is read.
    expect(subscriptions.observe).toHaveBeenCalledTimes(1);
    // Proposals that were already pending before the service started are counted after a restart.
    stored = [proposal("p3", "pending", s.id), proposal("p4", "approved", s.id)];
    const next = await f.reopen();
    expect((await next.list()).find((x) => x.id === s.id)!.awaitingDecision).toBe(1);
    // Keep + proposal + approval add up.
    const local = await next.addMember(s.id, { addedBy: "coordinator", create: { name: "L", guidance: "g" } });
    await next.suggestKeep(s.id, local.agent.id);
    expect((await next.list()).find((x) => x.id === s.id)!.awaitingDecision).toBe(2);
    await next.archive(s.id);
    expect((await next.list()).find((x) => x.id === s.id)!.awaitingDecision).toBe(0);
  });

  it("does not fail the list when the subscription service cannot be read", async () => {
    const subscriptions = {
      setSpaceArchived: vi.fn(async () => {}),
      forgetSpace: vi.fn(async () => {}),
      listProposals: vi.fn(async () => {
        throw new Error("subscription store broken");
      }),
      observe: vi.fn(() => () => {}),
    };
    const f = await fixture({ subscriptions: () => subscriptions });
    expect((await f.service.list())[0]).toMatchObject({ awaitingDecision: 0 });
    expect(f.errors.length).toBeGreaterThan(0);
  });
});

describe("has-result survives a restart", () => {
  it("counts a restart only when the continuation actually starts, once as a wake", async () => {
    const f = await fixture();
    const sessionId = f.detail.space.members[0].sessionId;
    const session = f.handles.get(sessionId)!.session;
    const prior = await begin(session, false);
    await finish(session, prior, "interrupted");
    const taskId = "resume";
    await event(session, "plugin/actspace.agent-service/task", {
      op: "restart", sessionId, taskId, submissionId: "restart:" + prior, runId: prior,
      continuationOf: "original", attempt: 1, messageId: "notice:" + prior,
    });
    expect(sessionFacts(session).notifications.filter(n => n.wake)).toHaveLength(0);
    await event(session, "plugin/actspace.agent-service/run", { sessionId, op: "start", runId: "second", taskId });
    expect(sessionFacts(session).running).toEqual({ id: "second", wake: true, noticeRunId: prior });
    await finish(session, "second", "completed");
    expect(sessionFacts(session).notifications.filter(n => n.wake)).toMatchObject([{ id: "second", noticeRunId: prior, outcome: "done" }]);
    expect(sessionFacts(session).notifications.filter(n => n.wake)).toHaveLength(1);
  });

  it("keeps 'has result' after restart, clears it on markViewed for good, and a later Run sets it again", async () => {
    const f = await fixture(),
      s = f.detail.space,
      id = s.members[0].sessionId,
      session = f.handles.get(id)!.session;
    const run = await begin(session);
    await finish(session, run, "completed");
    await f.service.sessionChanged(id);
    const status = async (service = f.service) => (await service.get(s.id))!.members[0].status;
    expect(await status()).toBe("has-result");
    // Restart: a new service over the same data and the same session logs.
    const restarted = await f.reopen();
    await restarted.start();
    expect(await status(restarted)).toBe("has-result");
    // Viewing it clears it, and the mark is written to the Space's own store.
    restarted.markViewed(s.id, id);
    await vi.waitFor(async () => expect(await status(restarted)).toBe("idle"));
    await vi.waitFor(async () =>
      expect(JSON.parse(await readFile(homePath(f.root, "spaces", s.id, "viewed.json"), "utf8"))).toEqual({
        schemaVersion: 1,
        runs: { [id]: run },
      }),
    );
    // space.json itself did not change for a view (no new Space version, no rewrite).
    expect(JSON.parse(await readFile(homePath(f.root, "spaces", s.id, "space.json"), "utf8"))).not.toHaveProperty("viewed");
    const again = await f.reopen();
    await again.start();
    expect(await status(again)).toBe("idle");
    // The next Run that ends normally is a new result.
    const second = await begin(session);
    await finish(session, second, "completed");
    await again.sessionChanged(id);
    expect(await status(again)).toBe("has-result");
    // A failed Run is an error, not a result; stopping or failing never leaves a stale "has result".
    const third = await begin(session);
    await finish(session, third, "failed");
    await again.sessionChanged(id);
    expect(await status(again)).toBe("error");
  });

  it("works for the coordinator session too, and a torn viewed file only loses the viewed marks", async () => {
    const f = await fixture(),
      s = f.detail.space,
      id = s.coordinator.sessionId,
      session = f.handles.get(id)!.session;
    const run = await begin(session);
    await finish(session, run, "completed");
    await f.service.sessionChanged(id);
    expect((await f.service.get(s.id))!.coordinator.status).toBe("has-result");
    f.service.markViewed(s.id, id);
    await vi.waitFor(async () => expect((await f.service.get(s.id))!.coordinator.status).toBe("idle"));
    await vi.waitFor(async () => expect(await readFile(homePath(f.root, "spaces", s.id, "viewed.json"), "utf8")).toContain(run));
    const { writeFile } = await import("node:fs/promises");
    await writeFile(homePath(f.root, "spaces", s.id, "viewed.json"), '{"schemaVersion":1,"runs":{');
    const restarted = await f.reopen();
    await restarted.start();
    expect((await restarted.get(s.id))!.coordinator.status).toBe("has-result");
  });

  it("ignores markViewed for a session that is in no Space, and for a deleted Space", async () => {
    const f = await fixture(),
      s = f.detail.space;
    f.service.markViewed(s.id, "not-a-session");
    const id = s.members[0].sessionId;
    await f.service.delete(s.id);
    f.service.markViewed(s.id, id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(f.errors).toEqual([]);
    await expect(readFile(homePath(f.root, "spaces", s.id, "viewed.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
