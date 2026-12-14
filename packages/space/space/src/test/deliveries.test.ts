import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homePath } from "@actspace/shared";
import { describe, expect, it, vi } from "vitest";
import { SpaceDeliveries } from "../deliveries.js";
import { SpaceManager } from "../service.js";
import { localMember } from "../members.js";
import { begin, event, finish, fixture } from "./helpers.js";

/** A successful `present` result as the tool journals it: relative paths are relative to the session workspace root. */
const present = (callId: string, ...paths: string[]) => ({
  name: "present",
  status: "completed",
  callId,
  detail: [{ label: "present", value: { files: paths.map((path) => ({ path, description: "ignored" })) } }],
});

describe("Space library = delivery record", () => {
  it("notifies once per present batch during a user-started member run without a result message", async () => {
    const f = await fixture();
    const space = f.detail.space;
    const id = space.members[0].sessionId;
    const session = f.handles.get(id)!.session;
    const changes: string[] = [];
    f.service.observe(space.id, change => { if (change.type === "library-changed") changes.push(change.type); });
    await event(session, "session/workspace-set", { workspaceRoot: f.root });
    const run = await begin(session, false);
    const batch = present("first", "report.md", "notes.md");
    await event(session, "tool/result", batch);
    await f.service.sessionChanged(id);
    expect(changes).toEqual(["library-changed"]);
    expect(await f.service.library(space.id)).toHaveLength(2);

    await event(session, "tool/result", batch);
    await f.service.sessionChanged(id);
    expect(changes).toHaveLength(1);
    await event(session, "tool/result", present("second", join(f.root, "report.md")));
    await f.service.sessionChanged(id);
    expect(changes).toHaveLength(2);
    expect(await f.service.library(space.id)).toHaveLength(2);
    await finish(session, run, "completed");
    await f.service.sessionChanged(id);
    expect((await f.service.messages(space.id)).entries).toEqual([]);
    expect(changes).toHaveLength(2);
  });

  it("only notifies for durable changes to the latest files, including a partially written batch", async () => {
    const f = await fixture();
    const changed = vi.fn();
    const deliveries = new SpaceDeliveries(f.root, "batch", changed);
    await deliveries.open();
    try {
      const file = { callId: "new", path: join(f.root, "report.md"), at: "2026-12-13T10:00:00Z" };
      const invalid = { ...file, callId: "invalid", at: "" };
      await expect(deliveries.record("member", f.agent.id, [invalid])).rejects.toThrow("Invalid delivery record");
      expect(changed).not.toHaveBeenCalled();
      await expect(deliveries.record("member", f.agent.id, [file, invalid])).rejects.toThrow("Invalid delivery record");
      expect(changed).toHaveBeenCalledTimes(1);
      await deliveries.record("member", f.agent.id, [file, { ...file, callId: "old", at: "2026-12-13T09:00:00Z" }]);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(deliveries.entries()).toMatchObject([file]);
    } finally { await deliveries.close(); }
  });

  it.each(["default", "selected", "reset"])("records member presentations in the %s workspace across restart", async mode => {
    const f = await fixture();
    const { space } = await f.service.create({
      name: "Library", memberAgentIds: [f.agent.id],
      ...(mode === "default" ? {} : { workDir: mode === "reset" ? "/other" : f.root }),
    });
    if (mode === "reset") await f.service.update(space.id, { workDir: null });
    const id = space.members[0].sessionId;
    const session = f.handles.get(id)!.session;
    const absolute = join(f.root, "absolute.txt");
    await writeFile(absolute, "one");
    await writeFile(join(f.root, "relative.txt"), "two");
    await event(session, "tool/result", present("first", "relative.txt", absolute));
    await f.service.sessionChanged(id);
    expect(await f.service.library(space.id)).toHaveLength(2);
    expect(await localMember(f.runtime, id).workDir()).toBe(f.root);
    expect(await localMember(f.runtime, space.coordinator.sessionId).workDir()).toBe(f.root);
    const next = await f.reopen();
    expect((await next.get(space.id))?.space.workDir).toBe(f.root);
    expect(await next.library(space.id)).toEqual(expect.arrayContaining([absolute, join(f.root, "relative.txt")].map(path =>
      expect.objectContaining({ path, sessionId: id, exists: true }))));
  });

  it("lists files handed over with present, merged by absolute path, newest first, with exists", async () => {
    const f = await fixture();
    const space = f.detail.space;
    const coordinator = f.handles.get(space.coordinator.sessionId)!.session;
    const member = f.handles.get(space.members[0].sessionId)!.session;
    const dir = join(f.root, "files");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "report.md"), "x");
    await event(coordinator, "session/workspace-set", { workspaceRoot: dir });
    await event(member, "tool/result", present("c1", join(dir, "report.md")));
    await new Promise((r) => setTimeout(r, 5));
    await event(coordinator, "tool/result", present("c2", "report.md", "gone.md"));
    // Coordinator does not own a tool result for a failed call, and other tools never count.
    await event(coordinator, "tool/result", { ...present("c3", "failed.md"), status: "failed" });
    await event(coordinator, "tool/result", { ...present("c4", "other.md"), name: "write" });
    await f.service.sessionChanged(space.members[0].sessionId);
    await f.service.sessionChanged(space.coordinator.sessionId);
    // Seeing the same session again records nothing new.
    await f.service.sessionChanged(space.coordinator.sessionId);
    const library = await f.service.library(space.id);
    expect(library.map((e) => [e.name, e.exists, e.deliveredBy.role, e.deliveredBy.name])).toEqual([
      ["gone.md", false, "coordinator", "协调 Agent"],
      ["report.md", true, "coordinator", "协调 Agent"],
    ]);
    expect(library.find((e) => e.name === "report.md")).toMatchObject({ path: join(dir, "report.md"), sessionId: space.coordinator.sessionId });
    expect(f.errors).toEqual([]);
  });

  it("resolves a member's relative path against its own workspace root and names the member", async () => {
    const f = await fixture();
    const space = f.detail.space;
    const member = f.handles.get(space.members[0].sessionId)!.session;
    await event(member, "session/workspace-set", { workspaceRoot: join(f.root, "tree-a") });
    await event(member, "tool/result", present("m1", "out/a.txt"));
    await f.service.sessionChanged(space.members[0].sessionId);
    const [entry] = await f.service.library(space.id);
    expect(entry).toMatchObject({
      path: join(f.root, "tree-a", "out", "a.txt"),
      name: "a.txt",
      exists: false,
      deliveredBy: { role: "member", agentId: f.agent.id, name: "Coder", removed: false },
    });
  });

  it("keeps a removed member's deliveries and its name", async () => {
    const f = await fixture();
    const space = f.detail.space;
    const added = await f.service.addMember(space.id, { create: { name: "Temp", description: "d", guidance: "g" }, addedBy: "coordinator" });
    const other = added.agent;
    const session = f.handles.get(added.member.sessionId)!.session;
    await event(session, "tool/result", present("t1", "/abs/temp.md"));
    // Removed before the Space ever looked at the session: removeMember reads it one last time.
    await f.service.removeMember(space.id, other.id);
    const [entry] = await f.service.library(space.id);
    expect(entry.deliveredBy).toEqual({ role: "member", agentId: other.id, name: "Temp", removed: true });
    const record = (await f.service.get(space.id))!.space;
    expect(record.removedMembers).toEqual([
      expect.objectContaining({ agentId: other.id, sessionId: added.member.sessionId, name: "Temp" }),
    ]);
    // Survives a restart.
    const next = await f.reopen();
    expect((await next.library(space.id))[0].deliveredBy.name).toBe("Temp");
  });

  it("never scans sessions or reconstructs deliveries during startup", async () => {
    const f = await fixture();
    const space = f.detail.space;
    const member = f.handles.get(space.members[0].sessionId)!.session;
    await event(member, "tool/result", present("old-1", "/abs/old.md"));
    await f.service.dispose();
    const file = homePath(f.root, "spaces", space.id, "deliveries.jsonl");
    await rm(file, { force: true });
    for (let i = 0; i < 2; i++) {
      const next = await f.reopen();
      await next.start();
      expect(await next.library(space.id)).toEqual([]);
      expect(await readFile(file, "utf8").catch(error => error.code)).toMatch(/^(ENOENT)?$/);
      await next.dispose();
    }
    expect(f.errors).toEqual([]);
  });

  it("does not create library/ for a new Space, and counts message directions", async () => {
    const f = await fixture();
    const space = f.detail.space;
    await expect(rm(homePath(f.root, "spaces", space.id, "library"))).rejects.toMatchObject({ code: "ENOENT" });
    const to = [{ kind: "agent" as const, agentId: f.agent.id }];
    await f.service.deliver({ kind: "agent", spaceId: space.id, from: { kind: "coordinator" }, to, text: "go" });
    await f.service.deliver({ kind: "agent", spaceId: space.id, from: { kind: "agent", agentId: f.agent.id }, to: [{ kind: "coordinator" }], text: "hi" });
    await f.service.deliver({ kind: "reply", spaceId: space.id, source: "mail", subscriptionId: "s", eventId: "e", text: "r" });
    const counts = await f.service.messageStats(space.id);
    expect(counts).toMatchObject({ coordinatorToMembers: 1, membersToCoordinator: 1, membersResults: 0, coordinatorToExternal: 1, externalToCoordinator: 0 });
    expect((await f.service.previewDelete(space.id))).not.toHaveProperty("libraryFileCount");
  });
});

it("records direct command deliveries relative to the caller workspace, persisting in the library", async () => {
  const f = await fixture();
  const space = f.detail.space;
  const memberId = space.members[0].sessionId;
  const changes: string[] = [];
  f.service.observe(space.id, change => changes.push(change.type));
  const dir = join(f.root, "command-files");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "report.md"), "report");
  await event(f.handles.get(memberId)!.session, "session/workspace-set", { workspaceRoot: dir });
  await expect(f.service.recordDelivery({ sessionId: memberId, path: "missing.md" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(f.service.recordDelivery({ sessionId: "outsider", path: "report.md" })).rejects.toMatchObject({ code: "NOT_MEMBER" });
  expect(changes).not.toContain("library-changed");
  const result = await f.service.recordDelivery({ sessionId: memberId, path: "report.md", description: "report" });
  expect(result.path).toBe(join(dir, "report.md"));
  expect(result.deliveryId).toBeTruthy();
  expect(changes.filter(type => type === "library-changed")).toHaveLength(1);
  expect(await f.service.library(space.id)).toMatchObject([{ path: result.path, exists: true, deliveredBy: { agentId: f.agent.id } }]);
  await f.service.archive(space.id);
  await expect(f.service.recordDelivery({ sessionId: memberId, path: "report.md" })).rejects.toMatchObject({ code: "ARCHIVED" });
  await f.service.dispose();
  const next = new SpaceManager({ dataRoot: f.root, roster: f.roster, board: f.board, runtime: () => f.runtime });
  await next.ready();
  try { expect(await next.library(space.id)).toMatchObject([{ path: result.path }]); }
  finally { await next.dispose(); }
});
