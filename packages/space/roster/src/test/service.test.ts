import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { homePath, type RosterChange, type SpaceRecord } from "@actspace/shared";
import { AgentRoster, assertCanOwnSession, listLocalAgents } from "../service.js";

const faults = vi.hoisted(() => ({ rename: false }));
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: async (...args: Parameters<typeof fs.rename>) => { if (faults.rename) throw new Error("Injected rename failure"); return fs.rename(...args); } };
});
const roots: string[] = [];
afterEach(async () => { faults.rename = false; for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true }); });
async function setup(options: Partial<ConstructorParameters<typeof AgentRoster>[0]> = {}) {
  const dataRoot = await mkdtemp(join(tmpdir(), "roster-test-")); roots.push(dataRoot);
  const roster = new AgentRoster({ dataRoot, listSessionsByAgent: async () => ({ items: [] }), ...options });
  await roster.ready();
  return { dataRoot, roster };
}

describe("AgentRoster", () => {
  it("assigns avatars in order when none is given, and reuses a freed number", async () => {
    const { roster } = await setup();
    const [a, b, c] = [await roster.create({ name: "A" }), await roster.create({ name: "B" }), await roster.create({ name: "C" })];
    expect([a.avatar, b.avatar, c.avatar]).toEqual([1, 2, 3]);
    await roster.delete(b.id);
    expect((await roster.create({ name: "D" })).avatar).toBe(2);
    expect((await roster.create({ name: "E", avatar: 9 })).avatar).toBe(9);
  });

  it("leaves avatar 0 untouched in memory and on disk", async () => {
    const { dataRoot } = await setup();
    const write = async (id: string, createdAt: string) => {
      const path = homePath(dataRoot, "agents", id, "agent.json");
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(path, JSON.stringify({ schemaVersion: 1, id, name: id, description: "", avatar: 0, model: null, scope: "global", origin: "migrated", createdAt }));
      return path;
    };
    const late = await write("agt_late", "2026-02-01T00:00:00.000Z");
    const early = await write("agt_early", "2026-01-01T00:00:00.000Z");
    const roster = new AgentRoster({ dataRoot });
    await roster.ready();
    expect((await roster.get("agt_early"))?.avatar).toBe(0);
    expect((await roster.get("agt_late"))?.avatar).toBe(0);
    expect(JSON.parse(await readFile(early, "utf8")).avatar).toBe(0);
    expect(JSON.parse(await readFile(late, "utf8")).avatar).toBe(0);
  });

  it("preserves invalid default record bytes instead of seeding over them", async () => {
    const { dataRoot, roster } = await setup();
    await roster.ready();
    const file = homePath(dataRoot, "agents", "agt_main", "agent.json");
    const data = JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), name: "Custom", engine: "invalid" });
    await writeFile(file, data);
    await expect(new AgentRoster({ dataRoot }).ready()).rejects.toThrow("agt_main");
    expect(await readFile(file, "utf8")).toEqual(data);
  });

  it("reports missing Agents in Chinese without exposing their internal id", async () => {
    const { roster } = await setup();
    const missing = "agt_missing_after_failed_growth";
    const message = "这个 Agent 不存在或已被删除，请刷新后重试。";
    await expect(roster.promote(missing)).rejects.toMatchObject({ code: "NOT_FOUND", message });
    await expect(roster.update(missing, { name: "留下" })).rejects.toMatchObject({ code: "NOT_FOUND", message });
    await expect(roster.previewDelete(missing)).rejects.toMatchObject({ code: "NOT_FOUND", message });
    await expect(roster.assertCanOwnSession(missing)).rejects.toMatchObject({ code: "NOT_FOUND", message });
  });

  it("creates, updates and deletes atomically, reads memory, and reloads durable state", async () => {
    const { dataRoot, roster } = await setup();
    const changes: RosterChange[] = [];
    const remove = roster.observe(change => changes.push(change));
    const agent = await roster.create({ name: "  Reviewer  " });
    expect(agent).toMatchObject({ schemaVersion: 1, name: "Reviewer", scope: "global", origin: "user", model: null, avatar: 1 });
    expect(agent.id).toMatch(/^agt_/);
    const path = homePath(dataRoot, "agents", agent.id, "agent.json");
    const metadata = await stat(path);
    expect(metadata.isFile()).toBe(true);
    if (process.platform !== "win32") expect(metadata.mode & 0o777).toBe(0o600);
    const model = { model: "openai:gpt-6.1" as const, thinking: "high" as const };
    const updated = await roster.update(agent.id, { name: "Coder", description: "reviews changes", avatar: 3, model });
    expect(Object.isFrozen(updated.model)).toBe(true);
    expect((await new AgentRoster({ dataRoot }).get(agent.id))).toEqual(updated);
    await writeFile(path, JSON.stringify({ ...updated, name: "disk-only" }));
    expect((await roster.get(agent.id))?.name).toBe("Coder");
    expect((await new AgentRoster({ dataRoot }).get(agent.id))?.name).toBe("disk-only");
    await roster.delete(agent.id);
    expect(await roster.get(agent.id)).toBeNull();
    expect(await new AgentRoster({ dataRoot }).get(agent.id)).toBeNull();
    expect(changes.map(change => change.type)).toEqual(["added", "updated", "removed"]);
    remove();
    await roster.create({ name: "Second" });
    expect(changes).toHaveLength(3);
  });

  it("ignores partial temporary files after a crash and preserves the old value on rename failure", async () => {
    const { dataRoot, roster } = await setup();
    const agent = await roster.create({ name: "Old" });
    const path = homePath(dataRoot, "agents", agent.id, "agent.json");
    await writeFile(`${path}.interrupted.tmp`, '{"schemaVersion":');
    const incomplete = homePath(dataRoot, "agents", "agt_incomplete");
    await mkdir(incomplete);
    await writeFile(join(incomplete, "agent.json.crashed.tmp"), "partial");
    expect((await new AgentRoster({ dataRoot }).list()).filter(item => item.origin !== "builtin")).toEqual([agent]);
    faults.rename = true;
    await expect(roster.update(agent.id, { name: "Lost" })).rejects.toThrow("Injected rename failure");
    faults.rename = false;
    expect(await roster.get(agent.id)).toEqual(agent);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(agent);
    expect((await roster.update(agent.id, { name: "Recovered" })).name).toBe("Recovered");
  });

  it("lists only global Agents by default, scopes locals, and promotes without moving identity", async () => {
    const { roster } = await setup({ getSpace: async id => ({ id, state: "active" }) as SpaceRecord });
    const global = await roster.create({ name: "Global" });
    const local = await roster.create({ name: "Worker", scope: { space: "spc_one" } });
    const evolved = await roster.create({ name: "Evolved", scope: { session: "session-one" } });
    expect(local.origin).toBe("coordinator");
    expect(evolved.origin).toBe("evolved");
    expect((await roster.list()).filter(item => item.origin !== "builtin")).toEqual([global]);
    expect(await listLocalAgents(roster, { space: "spc_one" })).toEqual([local]);
    expect(await roster.listLocal({ session: "session-one" })).toEqual([evolved]);
    expect(await roster.list({ scope: "all" })).toHaveLength(6);
    const promoted = await roster.promote(local.id, { name: "Kept" });
    expect(promoted).toMatchObject({ id: local.id, name: "Kept", scope: "global", origin: "coordinator", createdAt: local.createdAt });
    expect(promoted.promotedAt).toBeDefined();
    expect((await roster.list()).filter(item => item.origin !== "builtin")).toEqual([global, promoted]);
    expect((await roster.promote(local.id)).promotedAt).toBe(promoted.promotedAt);
  });

  it("rejects promotion from an archived or deleted Space and refuses unknown status", async () => {
    const { roster } = await setup({ getSpace: async id => id === "spc_archived" ? ({ id, state: "archived" }) as SpaceRecord : null });
    const archived = await roster.create({ name: "Archived", scope: { space: "spc_archived" } });
    const removed = await roster.create({ name: "Removed", scope: { space: "spc_deleted" } });
    await expect(roster.promote(archived.id)).rejects.toMatchObject({ code: "ARCHIVED", message: expect.stringMatching(/archived.*Restore/) });
    await expect(roster.promote(removed.id)).rejects.toMatchObject({ code: "NOT_FOUND", message: expect.stringContaining("deleted") });
    const { roster: noSpaces } = await setup();
    const unverified = await noSpaces.create({ name: "Unknown", scope: { space: "spc_one" } });
    await expect(noSpaces.promote(unverified.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await roster.get(archived.id))?.scope).toEqual({ space: "spc_archived" });
  });

  it("only accepts a global, existing Agent for an ordinary new session", async () => {
    const { roster } = await setup();
    const global = await roster.create({ name: "Global" });
    const local = await roster.create({ name: "Local", scope: { session: "session-one" } });
    expect(await assertCanOwnSession(roster, global.id)).toBe(global);
    await expect(roster.assertCanOwnSession(local.id)).rejects.toMatchObject({ code: "NOT_GLOBAL", message: expect.stringContaining("Promote") });
    await expect(roster.assertCanOwnSession("agt_missing")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await roster.delete(global.id);
    await expect(roster.assertCanOwnSession(global.id)).rejects.toMatchObject({ code: "NOT_FOUND", message: expect.stringContaining("已被删除") });
  });

  it("deletes local Agents and their configurations, preserving globals, bundles and session ownership", async () => {
    const { dataRoot, roster } = await setup();
    const local = await roster.create({ name: "Local", scope: { space: "spc_one" } });
    const global = await roster.create({ name: "Global" });
    const session = await roster.create({ name: "Session local", scope: { session: "s-one" } });
    const other = await roster.create({ name: "Other local", scope: { space: "spc_other" } });
    for (const id of [local.id, global.id]) {
      await mkdir(homePath(dataRoot, "harnessRepo", "agents", id), { recursive: true });
      await writeFile(homePath(dataRoot, "harnessRepo", "agents", id, "harness.yml"), "entries: []");
    }
    const pool = homePath(dataRoot, "harnessRepo", "bundles", "shared");
    await mkdir(pool, { recursive: true });
    await writeFile(join(pool, "package.json"), "{}");
    roster.trackSession("old-work", local.id);
    expect(await roster.deleteLocal({ space: "spc_one" })).toEqual([local.id]);
    expect(await stat(homePath(dataRoot, "harnessRepo", "agents", local.id)).catch(() => null)).toBeNull();
    expect(await stat(homePath(dataRoot, "agents", local.id)).catch(() => null)).toBeNull();
    expect((await roster.list({ scope: "all" })).filter(item => item.origin !== "builtin")).toEqual([global, session, other]);
    expect(roster.ownerOf("old-work")).toBe(local.id);
    expect(await roster.agentOfSession("old-work")).toBeNull();
    expect(await readFile(join(pool, "package.json"), "utf8")).toBe("{}");
    expect(await roster.deleteLocal({ session: "s-one" })).toEqual([session.id]);
    expect(await roster.deleteLocal({ space: "spc_one" })).toEqual([]);
  });

  it("serializes concurrent updates and isolates listener failures from committed mutations", async () => {
    const onObserverError = vi.fn();
    const { roster } = await setup({ onObserverError });
    roster.observe(() => { throw new Error("observer"); });
    const agent = await roster.create({ id: "agt_fixed", name: "A" });
    await Promise.all([roster.update(agent.id, { name: "B" }), roster.update(agent.id, { description: "C" })]);
    expect(await roster.get(agent.id)).toMatchObject({ name: "B", description: "C" });
    await expect(roster.create({ id: agent.id, name: "Duplicate" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(onObserverError).toHaveBeenCalledTimes(3);
  });

  it("validates paths and records, including unknown stored schema versions", async () => {
    const { dataRoot, roster } = await setup();
    await expect(roster.create({ id: "agt_../../escape", name: "bad" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(roster.create({ name: " " })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    const agent = await roster.create({ name: "valid" });
    const path = homePath(dataRoot, "agents", agent.id, "agent.json");
    await writeFile(path, JSON.stringify({ ...agent, schemaVersion: 2 }));
    await expect(new AgentRoster({ dataRoot }).ready()).rejects.toMatchObject({ code: "INVALID_ARGUMENT", message: expect.stringContaining(agent.id) });
  });

  it("adapts S pagination for recent sessions and resolves owners entirely in memory", async () => {
    const listSessionsByAgent = vi.fn(async () => ({ items: [{ sessionId: "s-work", ownerAgentId: "agt_one", metadata: { title: "Work" }, updatedAt: "2026-12-04T00:00:00Z", space: { spaceId: "spc_one", role: "worker" } }] as never }));
    const { roster } = await setup({ listSessionsByAgent });
    const agent = await roster.create({ id: "agt_one", name: "One" });
    roster.trackSession("s-work", agent.id);
    expect(await roster.agentOfSession("s-work")).toBe(agent);
    expect(await roster.sessionsOf(agent.id, { limit: 5, before: "cursor" })).toEqual([{ sessionId: "s-work", title: "Work", updatedAt: "2026-12-04T00:00:00Z", spaceId: "spc_one" }]);
    expect(listSessionsByAgent).toHaveBeenCalledWith(agent.id, { limit: 5, after: "cursor" });
    roster.trackSession("s-work", null);
    expect(roster.ownerOf("s-work")).toBeUndefined();
    expect(await roster.agentOfSession("s-work")).toBeNull();
    await expect(roster.sessionsOf(agent.id, { limit: 0 })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(await roster.detail(agent.id)).toMatchObject({ agent, config: { bundles: [], contextFiles: [] }, spaces: [] });
  });

  it.each([false, true])("rechecks busy work but preserves idle session ownership on delete (Space member: %s)", async inSpace => {
    let busy = false;
    const spaces = inSpace ? [{ spaceId: "spc_one", spaceName: "Build", sessionId: "s", role: "worker" as const }] : [];
    const { roster } = await setup({
      spacesOf: async () => spaces,
      busy: id => busy && id === "s",
      listSessionsByAgent: async ownerAgentId => ({ items: [{
        sessionId: "s", ownerAgentId, createdAt: "2026-12-01", updatedAt: "2026-12-02", metadata: {},
        throughJournalSeq: 1, accessState: "read-write" as const,
      }] }),
    });
    const agent = await roster.create({ name: "Worker" });
    roster.trackSession("s", agent.id);
    expect(await roster.previewDelete(agent.id)).toEqual({ spaces, sessionCount: 1 });
    busy = true;
    await expect(roster.delete(agent.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await roster.previewDelete(agent.id)).toEqual({ spaces, sessionCount: 1, busySessionIds: ["s"] });
    busy = false;
    await roster.delete(agent.id);
    expect(roster.ownerOf("s")).toBe(agent.id);
    expect(await roster.agentOfSession("s")).toBeNull();
    await expect(roster.assertCanOwnSession(agent.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("protects a busy Space member even before the session index lists it", async () => {
    const spaces = [{ spaceId: "spc_one", spaceName: "Build", sessionId: "worker", role: "worker" as const }];
    const { roster } = await setup({ spacesOf: async () => spaces, busy: id => id === "worker" });
    const agent = await roster.create({ name: "Worker" });
    expect(await roster.previewDelete(agent.id)).toMatchObject({ busySessionIds: ["worker"] });
    await expect(roster.delete(agent.id)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("previews a delete: which Spaces it is in and how many sessions it owns, across pages, without touching anything", async () => {
    const memberships = [{ spaceId: "spc_one", spaceName: "Build", sessionId: "s-in-space", role: "worker" as const }];
    const mine = (id: string) => ({ sessionId: id, ownerAgentId: "agt_one", metadata: {}, updatedAt: "2026-12-04T00:00:00Z" });
    const listSessionsByAgent = vi.fn(async (_id: string, input: { after?: string; limit: number }) => input.after === undefined
      ? { items: [mine("a"), mine("b")] as never, nextCursor: "page-2" }
      : { items: [mine("c"), { ...mine("other"), ownerAgentId: "agt_two" }] as never });
    const { roster } = await setup({ listSessionsByAgent, spacesOf: async id => id === "agt_one" ? memberships : [] });
    const one = await roster.create({ id: "agt_one", name: "One" });
    const two = await roster.create({ id: "agt_two", name: "Two" });
    expect(await roster.previewDelete(one.id)).toEqual({ spaces: memberships, sessionCount: 3 });
    expect(listSessionsByAgent).toHaveBeenNthCalledWith(1, "agt_one", { limit: 500 });
    expect(listSessionsByAgent).toHaveBeenNthCalledWith(2, "agt_one", { limit: 500, after: "page-2" });
    expect((await roster.previewDelete(two.id)).spaces).toEqual([]);
    expect(await roster.get(one.id)).toEqual(one);
    await expect(roster.previewDelete("agt_missing")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(roster.previewDelete("agt_../x")).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });
});

it("seeds the editable main, projects service availability, filters publication and rejects deletion while busy", async () => {
  let ready = false;
  const ref = { model: "openai:a" as const, thinking: null };
  const changes: RosterChange[] = [];
  const { roster } = await setup({
    models: { default: () => ready ? ref : null, available: candidate => ready && candidate.model === ref.model,
      setDefault: async value => { ready = !!value; } },
    onChange: change => changes.push(change),
    busy: id => ["active","pending","restart"].includes(id),
    listSessionsByAgent: async ownerAgentId => ({items: ["active","pending","restart","idle"].map(sessionId => ({
      sessionId,ownerAgentId,createdAt:"2026-11-02", updatedAt:"2026-11-03", metadata:{}, throughJournalSeq:1, accessState:"read-write" as const,
    }))}),
  });
  expect(await roster.get("agt_main")).toMatchObject({origin:"builtin",runnable:false,model:null});
  await expect(roster.create({name:"missing", model:ref})).rejects.toMatchObject({ code:"INVALID_ARGUMENT" });
  ready = true;
  expect(await roster.update("agt_main",{name:"Home",description:"editable",avatar:2,model:ref})).toMatchObject({name:"Home",runnable:true,model:ref});
  await expect(roster.delete("agt_main")).rejects.toThrow();
  await expect(roster.promote("agt_main")).rejects.toThrow();
  const follower = await roster.create({name:"Worker"});
  expect(changes.at(-1)).toMatchObject({agent:{id:follower.id,runnable:true}});
  await roster.create({name:"personal",scope:{session:"private"}});
  expect((await roster.list({scope:"published"})).map(a => a.id)).toEqual(["agt_main",follower.id]);
  expect(await roster.list({scope:"imported"})).toEqual([]);
  expect(await roster.previewDelete(follower.id)).toMatchObject({sessionCount:4,busySessionIds:["active","pending","restart"]});
  await expect(roster.delete(follower.id)).rejects.toThrow();
  await roster.update("agt_main",{model:null});
  expect(await roster.get(follower.id)).toMatchObject({model:null,runnable:false});
});
