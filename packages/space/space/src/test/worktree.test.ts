import { describe, expect, it, vi } from "vitest";
import type { HostWorktreeCreateResult, HostWorktreePort, SessionWorktreeContext } from "@actspace/shared";
import { fixture } from "./helpers.js";

function worktreeOf(index: number): SessionWorktreeContext {
  return {
    kind: "worktree",
    sourceWorkspaceRoot: "/work",
    workspaceRoot: `/wt/${index}`,
    baseBranch: "main",
    branch: `actspace/wt-${index}`,
    baseCommit: "abc",
    createdAt: "2026-12-04T00:00:00Z",
  };
}
function port(result?: (index: number) => HostWorktreeCreateResult) {
  let count = 0;
  const create = vi.fn(async (_input: { sourceWorkspaceRoot: string }): Promise<HostWorktreeCreateResult> => {
    const index = ++count;
    return result
      ? result(index)
      : { status: "created", workspaceRoot: `/wt/${index}`, worktree: worktreeOf(index) };
  });
  const remove = vi.fn(async (_worktree: SessionWorktreeContext) => {});
  return { create, remove } satisfies HostWorktreePort;
}

describe("Space Worker worktree isolation", () => {
  it("rejects moving a local member out of a managed worktree", async () => {
    const worktrees = port();
    const f = await fixture({ worktrees: () => worktrees });
    const { agent } = await f.service.addMember(f.detail.space.id, { addedBy: "coordinator", create: { name: "Dev", guidance: "Build" } });
    await expect(f.service.updateMember(f.detail.space.id, agent.id, { workDir: "/work" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(f.runtime.workspace).not.toHaveBeenCalled();
  });

  it("gives the first Worker the Space directory and the second and later ones their own worktree; the coordinator keeps the directory", async () => {
    const worktrees = port();
    const f = await fixture({ worktrees: () => worktrees });
    const s = f.detail.space;
    // Create: the coordinator and the first Worker both ran in "/work".
    expect(f.runtime.create).toHaveBeenNthCalledWith(1, "/work", expect.objectContaining({ space: { spaceId: s.id, role: "coordinator" } }));
    expect(f.runtime.create).toHaveBeenNthCalledWith(2, "/work", expect.objectContaining({ space: { spaceId: s.id, role: "worker" } }));
    expect(worktrees.create).not.toHaveBeenCalled();
    expect(s.members[0].worktree).toBeUndefined();

    const second = await f.roster.create({ name: "Second" });
    const added = await f.service.addMember(s.id, { agentId: second.id, addedBy: "user" });
    expect(worktrees.create).toHaveBeenCalledWith({ sourceWorkspaceRoot: "/work" });
    expect(f.runtime.create).toHaveBeenLastCalledWith("/wt/1", expect.objectContaining({ agentId: second.id }), worktreeOf(1));
    expect(added.member.worktree).toEqual({ path: "/wt/1", branch: "actspace/wt-1", baseBranch: "main" });
    // The model of that Worker is told about it; the first Worker is not.
    expect(f.service.sessionContext(added.member.sessionId)?.worktree).toEqual(added.member.worktree);
    expect(f.service.sessionContext(s.members[0].sessionId)?.worktree).toBeUndefined();
    expect(f.service.sessionContext(s.coordinator.sessionId)?.worktree).toBeUndefined();

    const third = await f.roster.create({ name: "Third" });
    await f.service.addMember(s.id, { agentId: third.id, addedBy: "coordinator" });
    expect(f.runtime.create).toHaveBeenLastCalledWith("/wt/2", expect.anything(), worktreeOf(2));
  });

  it("opens worktrees for the later members of a Space created with several", async () => {
    const worktrees = port();
    const f = await fixture({ worktrees: () => worktrees });
    const a = await f.roster.create({ name: "A" });
    const b = await f.roster.create({ name: "B" });
    const detail = await f.service.create({ name: "Two", workDir: "/work", memberAgentIds: [a.id, b.id] });
    expect(detail.space.members.map((m) => m.worktree?.path)).toEqual([undefined, "/wt/1"]);
  });

  it("keeps the original directory for a non-repository, a Host without the capability, and a git refusal, with a log line only for the last two", async () => {
    const notes: string[] = [];
    const plain = port(() => ({ status: "not_repository" }));
    const f = await fixture({ worktrees: () => plain, onNote: (m) => notes.push(m) });
    const second = await f.roster.create({ name: "Second" });
    const added = await f.service.addMember(f.detail.space.id, { agentId: second.id, addedBy: "user" });
    expect(added.member.worktree).toBeUndefined();
    expect(f.runtime.create).toHaveBeenLastCalledWith("/work", expect.anything());
    expect(notes).toEqual([]);

    const refused = port(() => ({ status: "failed", message: "no commits yet" }));
    const g = await fixture({ worktrees: () => refused, onNote: (m) => notes.push(m) });
    const third = await g.roster.create({ name: "Third" });
    await g.service.addMember(g.detail.space.id, { agentId: third.id, addedBy: "user" });
    expect(g.runtime.create).toHaveBeenLastCalledWith("/work", expect.anything());
    expect(notes.at(-1)).toContain("no commits yet");

    const h = await fixture({ onNote: (m) => notes.push(m) });
    const fourth = await h.roster.create({ name: "Fourth" });
    await h.service.addMember(h.detail.space.id, { agentId: fourth.id, addedBy: "user" });
    expect(h.runtime.create).toHaveBeenLastCalledWith("/work", expect.anything());
    expect(notes.at(-1)).toContain("no worktree capability");
  });

  it("removes the worktree again when the session it was made for cannot be created", async () => {
    const worktrees = port();
    const f = await fixture({ worktrees: () => worktrees });
    const second = await f.roster.create({ name: "Second" });
    f.runtime.create = vi.fn(async () => {
      throw new Error("create failed");
    });
    await expect(f.service.addMember(f.detail.space.id, { agentId: second.id, addedBy: "user" })).rejects.toThrow("create failed");
    expect(worktrees.remove).toHaveBeenCalledWith(worktreeOf(1));
    expect((await f.service.get(f.detail.space.id))?.members).toHaveLength(1);
  });
});
