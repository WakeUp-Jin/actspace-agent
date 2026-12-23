import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createCoreCodecRegistry, createSessionHeader, SessionJournal, type EventCodecRegistry } from "@actspace/session-journal";
import { SessionStore, type SessionHandle } from "@actspace/session-persistence";
import { JsonlSessionStorage, type JsonlWriterHooks } from "@actspace/session-persistence-jsonl";
import { createSessionProjectionService, type SessionProjectionService } from "@actspace/session-projection";
import { RuntimeSessionController } from "./session-controller.js";

// 会话摘要跨运行保留（perf-backlog S8）：重启后第一次列会话，日志没变的会话不重读、不重折叠。
// 这里每个 `run` 是同一个数据目录上的一次进程生命周期：自己的存储和控制器，记下它整份读过哪些日志。

const SOURCE = { ownerPluginId: "@actspace/core" } as const;
const registry = createCoreCodecRegistry();
const SUMMARIES = ["cache", "session-summaries.json"] as const;

function run(root: string, options: { registry?: EventCodecRegistry; projectionService?: SessionProjectionService; writerHooks?: JsonlWriterHooks } = {}) {
  const codecs = options.registry ?? registry;
  const storage = new JsonlSessionStorage({ dataRoot: root, runtimeId: "summaries", registry: codecs, ...(options.writerHooks ? { writerHooks: options.writerHooks } : {}) });
  const read: string[] = [];
  const inspect = storage.inspect.bind(storage);
  storage.inspect = async sessionId => { read.push(sessionId); return inspect(sessionId); };
  const sessions = new RuntimeSessionController({ dataRoot: root, runtimeId: "summaries", registry: codecs, profileId: "test", manifestDigest: "test", plugins: [],
    ...(options.projectionService ? { projectionService: options.projectionService } : {}) }, new SessionStore({ registry: codecs }, storage));
  return { sessions, storage, read, end: async () => { try { await sessions.closeAll(); } finally { await storage.close(); } } };
}
async function dataRoot<T>(body: (root: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "session-summaries-"));
  try { return await body(root); } finally { await rm(root, { recursive: true, force: true }); }
}

const event = (type: string, data: Record<string, unknown>, surface: "append" | null = null) => ({ type, eventVersion: 1, source: SOURCE, data: data as never, surface: surface ? { kind: surface } : null });
const title = (value: string) => event("session/title-set", { title: value });
/** One completed turn with a model request that reports usage and cost. */
function turn(id: string) {
  const turnId = `turn-${id}`, stepId = `step-${id}`, requestId = `request-${id}`;
  return [
    event("turn/start", { turnId }),
    event("step/start", { turnId, stepId }),
    event("user/message", { messageId: `user-${id}`, content: "question" }, "append"),
    event("request/header", { requestId, turnId, stepId }),
    event("request/context", { requestId, turnId, stepId, snapshot: {} }),
    event("assistant/message", { requestId, turnId, stepId, messageId: `assistant-${id}`, content: "answer", finishReason: "stop", usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 1, cost: 0.002, costCurrency: "USD" } }, "append"),
    event("step/end", { turnId, stepId, reason: "completed" }),
    event("turn/end", { turnId, reason: "completed" }),
  ];
}
async function write(session: SessionHandle, events: readonly ReturnType<typeof event>[]): Promise<void> {
  for (const item of events) await session.append(item);
  await session.flush();
}
/** A child Session written outside the controller, as a subagent's is: the controller never has it open. */
async function child(current: ReturnType<typeof run>, parent: SessionHandle, sessionId: string, origin: "side-chat" | "delegation" | "fork", events: readonly ReturnType<typeof event>[] = []): Promise<SessionHandle> {
  const session = await current.sessions.store.create({ sessionId, createdAt: new Date().toISOString(), createdWith: parent.header.createdWith,
    lineage: { origin, parentSessionId: parent.header.sessionId, parentBoundarySeq: 0, ...(origin === "delegation" ? { parentCallId: "call", seedDigest: "test" } : {}), delegationDepth: origin === "delegation" ? 1 : 0 } });
  await write(session, events);
  await session.close();
  return session;
}

it("a restart lists Sessions from the summaries earlier runs kept: no Journal is read, and the list is the one a cold run gives", () => dataRoot(async root => {
  // Run 1 writes Sessions of every shape the list shows.
  const first = run(root);
  await write(await first.sessions.create("talked", "/w/talked"), [title("Talked"), ...turn("a"), ...turn("b")]);
  await write(await first.sessions.create("pinned", "/w"), [title("Pinned"), event("session/pinned-set", { pinned: true })]);
  await write(await first.sessions.create("archived", "/w"), [event("session/archived-set", { archived: true })]);
  await write(await first.sessions.create("moved", "/w/before"), [event("session/workspace-set", { workspaceRoot: "/w/after" })]);
  await write(await first.sessions.create("planned", "/w"), [event("agent/mode-set", { mode: "plan", revision: 1, changedAt: "2026-12-21T00:00:00.000Z", source: "user" })]);
  await first.sessions.create("chat", undefined, "chat");
  await first.sessions.create("in-worktree", "/w/tree", "agent", { kind: "worktree", sourceWorkspaceRoot: "/w", workspaceRoot: "/w/tree", baseBranch: "main", branch: "feature", baseCommit: "abc", createdAt: "2026-12-21T00:00:00.000Z" });
  await first.sessions.create("engineer", "/w", "agent", undefined, { runId: "run-1" });
  await first.sessions.create("member", "/w", "agent", undefined, undefined, { agentId: "agt_one", space: { spaceId: "spc_one", role: "worker" } });
  const parent = await first.sessions.create("parent", "/w", "agent", undefined, undefined, { agentId: "agt_manager" });
  const side = await child(first, parent, "side", "side-chat", [title("Side")]);
  await child(first, parent, "delegated", "delegation", turn("d"));
  await child(first, side, "nested", "delegation");
  await child(first, parent, "forked", "fork");
  const ids = [...await first.sessions.store.listSessionIds()];
  expect(ids).toHaveLength(14);
  await first.end();

  // Run 2 lists once. The children were never open in a controller, so nothing kept them yet: they are folded and kept now.
  const second = run(root);
  await second.sessions.list();
  expect([...second.read].sort()).toEqual(["delegated", "forked", "nested", "side"]);
  await second.end();

  const warm = run(root);
  const listed = await warm.sessions.list();
  const summaries = await warm.sessions.globalSessionSummaries();
  const byAgent = await warm.sessions.listByAgent("agt_manager");
  expect(warm.read).toEqual([]);
  await warm.end();

  // Control: without the kept summaries every Journal is read, and every answer is the same.
  await rm(join(root, ...SUMMARIES));
  const cold = run(root);
  expect(await cold.sessions.list()).toEqual(listed);
  expect([...new Set(cold.read)].sort()).toEqual([...ids].sort());
  expect(await cold.sessions.globalSessionSummaries()).toEqual(summaries);
  expect(await cold.sessions.listByAgent("agt_manager")).toEqual(byAgent);
  await cold.end();

  // And the list says what was written.
  const item = (sessionId: string) => listed.find(entry => entry.sessionId === sessionId)!;
  expect(listed.map(entry => entry.sessionId).sort()).toEqual([...ids].sort());
  expect(item("talked")).toMatchObject({ metadata: { title: "Talked", pinned: false, archived: false }, completedTurnCount: 2, workspaceRoot: "/w/talked", profileId: "test", agentMode: "agent", ownerAgentId: "agt_main" });
  expect(summaries.find(entry => entry.sessionId === "talked")!.usage).toMatchObject({ inputTokens: 200, outputTokens: 40, totalTokens: 252, costUsd: 0.004 });
  expect(item("pinned").metadata).toEqual({ title: "Pinned", pinned: true, archived: false });
  expect(item("archived").metadata.archived).toBe(true);
  expect(item("moved").workspaceRoot).toBe("/w/after");
  expect(item("planned")).toMatchObject({ agentMode: "plan", agentModeRevision: 1 });
  expect(item("chat")).toMatchObject({ agentForm: "agent", agentMode: "chat" });
  expect(item("in-worktree").worktree).toMatchObject({ branch: "feature" });
  expect(item("engineer").harnessEngineer).toEqual({ runId: "run-1" });
  expect(item("member")).toMatchObject({ ownerAgentId: "agt_one", space: { spaceId: "spc_one", role: "worker" } });
  for (const attached of ["parent", "side", "delegated", "nested"]) expect(item(attached).ownerAgentId).toBe("agt_manager");
  expect(item("forked").ownerAgentId).toBe("agt_main");
  expect(byAgent.items.map(entry => entry.sessionId).sort()).toEqual(["delegated", "nested", "parent", "side"]);
}));

it("a Session this run wrote and closed, at shutdown or when it went idle, is listed by the next run without its Journal being read", () => dataRoot(async root => {
  const first = run(root);
  await write(await first.sessions.create("idle", "/w"), [title("Went idle"), ...turn("a")]);
  expect(await first.sessions.release("idle")).toBe(true);
  const open = await first.sessions.create("open", "/w");
  await write(open, [title("Open until shutdown")]);
  // Written after the last flush: shutdown itself makes it durable, and the kept summary has it.
  await open.append(event("session/pinned-set", { pinned: true }));
  await first.end();

  const second = run(root);
  const listed = await second.sessions.list();
  expect(second.read).toEqual([]);
  expect(listed.map(entry => [entry.sessionId, entry.metadata.title, entry.metadata.pinned, entry.completedTurnCount]).sort()).toEqual([["idle", "Went idle", false, 1], ["open", "Open until shutdown", true, 0]]);
  // Resumed, changed and closed again without ever listing: the summary follows the Journal.
  await write(await second.sessions.resume("open"), [title("Renamed")]);
  await second.end();

  const third = run(root);
  const warm = await third.sessions.list();
  expect(warm.find(entry => entry.sessionId === "open")!.metadata.title).toBe("Renamed");
  expect(third.read).toEqual([]);
  await third.end();

  // Control: folded from the Journals, the list is the same.
  await rm(join(root, ...SUMMARIES));
  const cold = run(root);
  expect(await cold.sessions.list()).toEqual(warm);
  expect([...cold.read].sort()).toEqual(["idle", "open"]);
  await cold.end();
}));

it("a Journal that changed since its summary was kept is read again, and only that one", () => dataRoot(async root => {
  const first = run(root);
  for (const id of ["a", "b", "c"]) await write(await first.sessions.create(id, "/w"), [title(`first ${id}`)]);
  await first.end();

  // Another process (another Host on the same data directory) appends to one Session and removes another.
  const other = new JsonlSessionStorage({ dataRoot: root, runtimeId: "other", registry });
  const writer = await other.open("b", "write");
  const seed = (await writer.read()).events;
  await writer.append([new SessionJournal({ registry, seed }).append(title("changed elsewhere"))]);
  await writer.close();
  await other.close();
  await rm(join(root, "sessions", "c"), { recursive: true });

  const second = run(root);
  const listed = await second.sessions.list();
  expect(second.read).toEqual(["b"]);
  expect(listed.map(entry => [entry.sessionId, entry.metadata.title]).sort()).toEqual([["a", "first a"], ["b", "changed elsewhere"]]);
  await second.end();
  // What the second run folded is kept in turn; the removed Session is gone from the kept copy.
  const kept = JSON.parse(await readFile(join(root, ...SUMMARIES), "utf8")) as { sessions: { summary: { sessionId: string } }[] };
  expect(kept.sessions.map(entry => entry.summary.sessionId).sort()).toEqual(["a", "b"]);
  const third = run(root);
  expect((await third.sessions.list()).map(entry => entry.sessionId).sort()).toEqual(["a", "b"]);
  expect(third.read).toEqual([]);
  await third.end();
}));

it("attached children show their parent's owner as it is now, reading only the Journal that changed", () => dataRoot(async root => {
  const first = run(root);
  const parent = await first.sessions.create("parent", "/w", "agent", undefined, undefined, { agentId: "agt_before" });
  const side = await child(first, parent, "side", "side-chat");
  await child(first, side, "nested", "delegation");
  await child(first, parent, "forked", "fork");
  await first.sessions.list();
  await first.end();
  const owners = async (current: ReturnType<typeof run>) => Object.fromEntries((await current.sessions.list()).map(entry => [entry.sessionId, entry.ownerAgentId]));

  // The parent changes hands in a run that never lists: only the parent's summary is replaced.
  const second = run(root);
  await write(await second.sessions.resume("parent"), [event("session/agent-set", { ownerAgentId: "agt_after" })]);
  await second.end();
  const third = run(root);
  expect(await owners(third)).toEqual({ parent: "agt_after", side: "agt_after", nested: "agt_after", forked: "agt_main" });
  expect(third.read).toEqual([]);
  // Reading one child learns the parent's owner from the parent's kept summary, not from the parent's Journal.
  expect((await third.sessions.inspect("side")).ownerAgentId).toBe("agt_after");
  expect(third.read).toEqual(["side"]);
  await third.end();

  // The parent changes behind this data directory's back: it is read again, the children are not.
  const other = new JsonlSessionStorage({ dataRoot: root, runtimeId: "other", registry });
  const writer = await other.open("parent", "write");
  await writer.append([new SessionJournal({ registry, seed: (await writer.read()).events }).append(event("session/agent-set", { ownerAgentId: null }))]);
  await writer.close();
  await other.close();
  const fourth = run(root);
  expect(await owners(fourth)).toEqual({ parent: "agt_main", side: "agt_main", nested: "agt_main", forked: "agt_main" });
  expect(fourth.read).toEqual(["parent"]);
  await fourth.end();

  // A parent that is open in this run answers from memory.
  const fifth = run(root);
  await write(await fifth.sessions.resume("parent"), [event("session/agent-set", { ownerAgentId: "agt_live" })]);
  fifth.read.length = 0;
  expect(await owners(fifth)).toEqual({ parent: "agt_live", side: "agt_live", nested: "agt_live", forked: "agt_main" });
  expect(fifth.read).toEqual([]);
  await fifth.end();
}));

// 打开会话之前要先问几件事：归哪个 Agent（决定用哪个 Harness）、是不是子 Agent 的会话（那种不由这里打开）、
// 归不归 Space、是不是工程师的会话、工作目录在哪（决定让不让写）。紧接着的打开本来就要把日志读一遍，
// 这几问不该先把它读一遍（perf-backlog S11）。
it("what is asked about a Session before it is opened is answered from its kept summary: no Journal is read, and each answer is what inspect gives", () => dataRoot(async root => {
  const first = run(root);
  await first.sessions.create("unowned", "/w");
  await first.sessions.create("member", "/w", "agent", undefined, undefined, { agentId: "agt_one", space: { spaceId: "spc_one", role: "worker" } });
  // A worker lent to a Space another Host owns: the Host refuses direct writes to it on this binding.
  const binding = { pairingId: "pair", ownerHostId: "host_owner", spaceId: "spc_two", memberId: "member", hostId: "host_here", agentId: "agt_two" };
  await first.sessions.create("visiting", "/w", "agent", undefined, undefined, { agentId: "agt_two", space: { spaceId: "spc_two", role: "worker", binding } });
  await first.sessions.create("engineer", "/w", "agent", undefined, { runId: "run-1" });
  await write(await first.sessions.create("moved", "/w/before"), [event("session/workspace-set", { workspaceRoot: "/w/after" })]);
  const parent = await first.sessions.create("parent", "/w", "agent", undefined, undefined, { agentId: "agt_manager" });
  const side = await child(first, parent, "side", "side-chat");
  await child(first, side, "nested", "delegation");
  await child(first, parent, "forked", "fork");
  // The children were never open in a controller; listing keeps their summaries.
  await first.sessions.list();
  await first.end();
  const ids = ["unowned", "member", "visiting", "engineer", "moved", "parent", "side", "nested", "forked"];
  const each = async <T>(ask: (id: string) => Promise<T>) => {
    const answered: Record<string, T> = {};
    for (const id of ids) answered[id] = await ask(id);
    return answered;
  };
  /** The fields a summary and `inspect` both carry under the same name. */
  const shared = (value: Awaited<ReturnType<RuntimeSessionController["summaryOf"]>> | Awaited<ReturnType<RuntimeSessionController["inspect"]>>) => ({
    sessionId: value.sessionId, ownerAgentId: value.ownerAgentId, lineage: value.lineage, space: value.space, harnessEngineer: value.harnessEngineer,
    workspaceRoot: value.workspaceRoot, worktree: value.worktree, accessState: value.accessState, throughJournalSeq: value.throughJournalSeq,
    createdAt: value.createdAt, updatedAt: value.updatedAt, agentForm: value.agentForm, agentMode: value.agentMode, usage: value.usage,
  });

  const warm = run(root);
  const asked = await each(id => warm.sessions.summaryOf(id));
  expect(warm.read).toEqual([]);
  await warm.end();

  // Control: a run that answers from the Journals, with and without the kept summaries.
  const inspected = run(root);
  expect(await each(async id => shared(await inspected.sessions.inspect(id)))).toEqual(await each(async id => shared(asked[id]!)));
  expect([...inspected.read].sort()).toEqual([...ids].sort());
  await inspected.end();
  await rm(join(root, ...SUMMARIES));
  const cold = run(root);
  expect(await each(id => cold.sessions.summaryOf(id))).toEqual(asked);
  expect([...new Set(cold.read)].sort()).toEqual([...ids].sort());
  await cold.end();

  // `nested` hangs under `side`, which has no owner of its own: the owner of one Session is looked up one level up, as `inspect` does.
  expect(Object.fromEntries(ids.map(id => [id, asked[id]!.ownerAgentId]))).toEqual({
    unowned: "agt_main", member: "agt_one", visiting: "agt_two", engineer: "agt_main", moved: "agt_main", parent: "agt_manager", side: "agt_manager", nested: "agt_main", forked: "agt_main",
  });
  expect(Object.fromEntries(ids.map(id => [id, asked[id]!.lineage]))).toMatchObject({
    unowned: null, member: null, visiting: null, engineer: null, moved: null,
    side: { origin: "side-chat", parentSessionId: "parent" }, nested: { origin: "delegation", parentSessionId: "side" }, forked: { origin: "fork", parentSessionId: "parent" },
  });
  expect(asked.member!.space).toEqual({ spaceId: "spc_one", role: "worker" });
  expect(asked.visiting!.space).toEqual({ spaceId: "spc_two", role: "worker", binding });
  expect(asked.engineer).toMatchObject({ harnessEngineer: { runId: "run-1" } });
  expect(asked.moved).toMatchObject({ workspaceRoot: "/w/after" });
  expect(ids.filter(id => asked[id]!.space !== undefined || asked[id]!.harnessEngineer !== undefined)).toEqual(["member", "visiting", "engineer"]);
}));

it("the answers follow the Journal: a summary older than its Journal is not used, an open Session answers from memory, a missing one is not found", () => dataRoot(async root => {
  const first = run(root);
  await first.sessions.create("moved", "/w", "agent", undefined, undefined, { agentId: "agt_before" });
  const parent = await first.sessions.create("parent", "/w", "agent", undefined, undefined, { agentId: "agt_before" });
  await child(first, parent, "side", "side-chat");
  await first.sessions.list();
  await first.end();

  // Another process changes two owners behind this data directory's back.
  const other = new JsonlSessionStorage({ dataRoot: root, runtimeId: "other", registry });
  for (const id of ["moved", "parent"]) {
    const writer = await other.open(id, "write");
    await writer.append([new SessionJournal({ registry, seed: (await writer.read()).events }).append(event("session/agent-set", { ownerAgentId: "agt_after" }))]);
    await writer.close();
  }
  await other.close();

  const second = run(root);
  const owner = async (id: string) => (await second.sessions.summaryOf(id)).ownerAgentId;
  expect(await owner("moved")).toBe("agt_after");
  expect(second.read).toEqual(["moved"]);
  // The child's own Journal did not change; its parent's did, and only the parent is read.
  expect(await owner("side")).toBe("agt_after");
  expect(second.read).toEqual(["moved", "parent"]);

  // Open in this run: the answer is the one in memory. What `moved` just appended has not reached the disk, so the summary
  // kept for it a moment ago still describes the Journal that is there; it is not the answer.
  const open = await second.sessions.resume("moved");
  for (const item of [event("session/agent-set", { ownerAgentId: "agt_live" }), title("Renamed while open")]) await open.append(item);
  await write(await second.sessions.resume("parent"), [event("session/agent-set", { ownerAgentId: "agt_live" })]);
  second.read.length = 0;
  expect(await second.sessions.summaryOf("moved")).toMatchObject({ ownerAgentId: "agt_live", title: "Renamed while open" });
  expect(await owner("side")).toBe("agt_live");
  expect(second.read).toEqual([]);
  await open.flush();

  // The Host turns this rejection into "Session not found".
  await expect(second.sessions.summaryOf("missing")).rejects.toMatchObject({ code: "ENOENT" });
  await second.end();

  // Removed after its summary was kept: the kept summary does not answer for it.
  await rm(join(root, "sessions", "moved"), { recursive: true });
  const third = run(root);
  await expect(third.sessions.summaryOf("moved")).rejects.toMatchObject({ code: "ENOENT" });
  await third.end();
}));

it("summaries kept under another summary version, projection version or codec set are folded again; a Harness projection changes nothing", () => dataRoot(async root => {
  const first = run(root);
  for (const id of ["a", "b"]) await write(await first.sessions.create(id, "/w"), [title(id)]);
  await first.end();
  const path = join(root, ...SUMMARIES);
  const original = await readFile(path, "utf8");
  const key = JSON.parse((JSON.parse(original) as { key: string }).key) as [number, string, [string, number][]];
  expect(key[1]).toBe(registry.digest);
  expect(key[2].map(([name]) => name)).toEqual(expect.arrayContaining(["metadata", "ownerAgentId", "providerUsage", "sessionStats", "updatedAt", "workspaceRoot", "agentMode"]));
  const listedWith = async (options: Parameters<typeof run>[1]) => { const current = run(root, options); try { await current.sessions.list(); return [...current.read].sort(); } finally { await current.end(); } };
  const withKey = (changed: unknown) => writeFile(path, JSON.stringify({ ...JSON.parse(original), key: JSON.stringify(changed) }));

  // A Harness contributes projections of its own between runs. None of them feeds a summary.
  const projectionService = createSessionProjectionService();
  projectionService.registerContributor({ id: "test.extra", register: target => { target.register({ key: "extra", stateVersion: 7, init: () => 0, apply: state => state, view: state => state }); } });
  expect(await listedWith({ projectionService })).toEqual([]);

  await withKey([key[0] + 1, key[1], key[2]]);
  expect(await listedWith({})).toEqual(["a", "b"]);

  await withKey([key[0], key[1], key[2].map(([name, version]) => [name, name === "metadata" ? version + 1 : version])]);
  expect(await listedWith({})).toEqual(["a", "b"]);

  await writeFile(path, original);
  expect(await listedWith({})).toEqual([]);
  const wider = createCoreCodecRegistry([{ type: "plugin/@test/summaries/note", ownerPluginId: "@test/summaries", currentVersion: 1, criticality: "ignorable", validate: () => undefined }]);
  expect(wider.digest).not.toBe(registry.digest);
  expect(await listedWith({ registry: wider })).toEqual(["a", "b"]);
  // That run kept its own; the first codec set finds them folded under another one.
  expect(await listedWith({ registry: wider })).toEqual([]);
  expect(await listedWith({})).toEqual(["a", "b"]);
}));

it("a Session whose last write never reached the disk keeps no summary, and the next run lists what the Journal holds", () => dataRoot(async root => {
  let failing = false;
  const first = run(root, { writerHooks: { before: operation => { if (failing && operation === "append-write") throw new Error("disk full"); } } });
  const session = await first.sessions.create("lossy", "/w");
  await write(session, [title("on disk")]);
  failing = true;
  await session.append(title("lost")).catch(() => undefined);
  await first.end().catch(() => undefined);

  const second = run(root);
  expect((await second.sessions.list()).map(entry => [entry.sessionId, entry.metadata.title])).toEqual([["lossy", "on disk"]]);
  expect(second.read).toContain("lossy");
  await second.end();
}));

it("the summary folded from a fixed Journal is pinned, together with the versions that summaries are kept under", () => dataRoot(async root => {
  const storage = new JsonlSessionStorage({ dataRoot: root, runtimeId: "pin", registry });
  const at = (second: number) => `2026-12-21T00:00:${String(second).padStart(2, "0")}.000Z`;
  let clock = 0;
  const journal = new SessionJournal({ registry, now: () => at(++clock) });
  const handle = await storage.create(createSessionHeader({ sessionId: "pinned-journal", createdAt: at(0), cwd: "/w/before", lineage: null,
    worktree: { kind: "worktree", sourceWorkspaceRoot: "/w", workspaceRoot: "/w/before", baseBranch: "main", branch: "feature", baseCommit: "abc", createdAt: at(0) },
    harnessEngineer: { runId: "run-1" }, space: { spaceId: "spc_one", role: "worker" },
    createdWith: { profileId: "pin-profile", runtimeContractVersion: "1", manifestDigest: "pin", plugins: [], codecSetDigest: registry.digest, presetId: "actspace.chat" } }));
  const auxiliary = { sessionId: "pinned-journal", purpose: "session-title", logicalRequestId: "title-1", attemptId: "title-1-1", attempt: 1, routeId: "route", model: "model", startedAt: at(0) };
  await handle.append([
    event("session/agent-set", { ownerAgentId: "agt_one" }),
    title("Pinned journal"),
    event("session/pinned-set", { pinned: true }),
    event("session/archived-set", { archived: true }),
    event("session/workspace-set", { workspaceRoot: "/w/after" }),
    event("agent/mode-set", { mode: "plan", revision: 1, changedAt: at(0), source: "user" }),
    ...turn("a"),
    event("llm/auxiliary-start", auxiliary),
    event("llm/auxiliary-end", { ...auxiliary, finishedAt: at(0), status: "completed", usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, cost: 0.001, costCurrency: "USD", source: "provider-reported" } }),
    event("turn/start", { turnId: "turn-open" }),
  ].map(item => journal.append(item)));
  await handle.close();
  await storage.close();

  const current = run(root);
  const [summary] = await current.sessions.globalSessionSummaries();
  await current.end();
  const [summaryVersion, , stateVersions] = JSON.parse((JSON.parse(await readFile(join(root, ...SUMMARIES), "utf8")) as { key: string }).key) as [number, string, [string, number][]];

  // 这条断言失败，说明同一份日志现在折叠出的摘要和以前不一样了，或者摘要依赖的版本号变了。
  // 摘要按「日志没变就不重算」存在用户的 cache/session-summaries.json 里：行为变了而版本号没变，老用户会一直看到旧摘要。
  // 改了某个投影怎么折叠：把它的 stateVersion 加一；改了 summary() 怎么从快照取字段：把 SUMMARY_VERSION 加一。然后再更新这里的期望值。
  expect({ summaryVersion, stateVersions: Object.fromEntries(stateVersions), summary }).toEqual({
    summaryVersion: 2,
    stateVersions: { agentMode: 1, contextEstimate: 1, delegations: 1, metadata: 1, modelSelection: 1, ownerAgentId: 1, pendingInbox: 3, permissionMode: 1, providerUsage: 3, sessionGrants: 1, sessionStats: 3, surface: 1, tools: 2, updatedAt: 2, workspaceRoot: 1 },
    summary: {
      sessionId: "pinned-journal", throughJournalSeq: 16, summaryVersion: 2, createdAt: at(0), updatedAt: at(17), workspaceRoot: "/w/after",
      worktree: { kind: "worktree", sourceWorkspaceRoot: "/w", workspaceRoot: "/w/before", baseBranch: "main", branch: "feature", baseCommit: "abc", createdAt: at(0) },
      profileId: "pin-profile", agentForm: "chat", agentFormId: "actspace.main", agentMode: "plan", agentModeRevision: 1,
      title: "Pinned journal", pinned: true, archived: true, completedTurnCount: 1,
      usage: { inputTokens: 110, outputTokens: 22, cacheReadTokens: 5, cacheWriteTokens: 1, totalTokens: 138, costUsd: 0.003 },
      accessState: "read-write", lineage: null, harnessEngineer: { runId: "run-1" }, ownerAgentId: "agt_one", space: { spaceId: "spc_one", role: "worker" },
    },
  });
}));
