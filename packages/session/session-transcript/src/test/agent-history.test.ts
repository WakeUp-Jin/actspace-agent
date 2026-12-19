import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCordisRoot, emitNotification } from "@actspace/cordis-adapter";
import { PromptExtensionRegistry } from "@actspace/prompt";
import type { RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import { ContextTextRegistry } from "../../../../context/context-texts/src/registry.js";
import { apply, type SessionTranscriptService } from "../plugin.js";
import { isSessionTranscriptReadPath } from "../paths.js";
import { AGENT_HISTORY_TOOL, createAgentHistoryExecutor, queryAgentHistory } from "../query.js";
import { sessionInventory } from "../history.js";
import { PROMPT_ID } from "../prompt.js";
import { OWN_HISTORY_PROMPT_ID } from "../texts.js";

const roots: string[] = [];
afterEach(async () => { for (const dir of roots.splice(0)) await rm(dir, { force: true, recursive: true }); });
function item(id: string, ownerAgentId = "agt_one", spaceId?: string): RuntimeSessionListItem {
  return { sessionId: id, ownerAgentId, updatedAt: "2026-12-04T00:00:00Z", metadata: { title: `Title ${id}`, archived: false, pinned: false },
    ...(spaceId ? { space: { spaceId, role: "worker" } } : {}) } as RuntimeSessionListItem;
}
function pages(items: readonly RuntimeSessionListItem[]) {
  return { listByAgent: vi.fn(async (_agentId: string, input: { after?: string; limit: number }) => {
    const offset = input.after ? items.findIndex(item => item.sessionId === input.after) + 1 : 0;
    const page = items.slice(offset, offset + input.limit);
    return { items: page, ...(offset + page.length < items.length ? { nextCursor: page.at(-1)!.sessionId } : {}) };
  }) };
}

describe("Agent transcript scope", () => {
  it("allows every owned record, including ones outside the recent 20, and leaves other owners gated", () => {
    const owners = new Map(Array.from({ length: 60 }, (_, index) => [`s-${index}`, index < 40 ? "agt_one" : "agt_two"]));
    const access = { sessionId: "s-0", owners: { ownerOf: (id: string) => owners.get(id) } };
    for (let index = 0; index < 40; index++) expect(isSessionTranscriptReadPath("/data", `/data/sessions/s-${index}/transcript.md`, access)).toBe(true);
    expect(isSessionTranscriptReadPath("/data", "/data/sessions/s-55/transcript.md", access)).toBe(false);
    expect(isSessionTranscriptReadPath("/data", "/data/sessions/unknown/transcript.md", access)).toBe(false);
    expect(isSessionTranscriptReadPath("/data", "/data/sessions/s-39/journal.jsonl", access)).toBe(false);
    expect(isSessionTranscriptReadPath("/data", "/data/sessions", access)).toBe(false);
    owners.set("s-39", "agt_two");
    expect(isSessionTranscriptReadPath("/data", "/data/sessions/s-39/transcript.md", access)).toBe(false);
    owners.set("s-0", "agt_main");
    expect(isSessionTranscriptReadPath("/data", "/data/sessions/unopened/transcript.md", access)).toBe(true);
    owners.delete("s-0"); // Base sessions preserve their existing read policy.
    expect(isSessionTranscriptReadPath("/data", "/data/sessions/s-55/transcript.md", access)).toBe(true);
  });

  it("does exactly two memory lookups at 1k and 10k records, without inspecting any Journal", () => {
    for (const count of [1_000, 10_000]) {
      const owners = new Map(Array.from({ length: count }, (_, index) => [`s-${index}`, "agt_one"]));
      const ownerOf = vi.fn((id: string) => owners.get(id));
      expect(isSessionTranscriptReadPath("/data", `/data/sessions/s-${count - 1}/transcript.md`, { sessionId: "s-0", owners: { ownerOf } })).toBe(true);
      expect(ownerOf).toHaveBeenCalledTimes(2);
    }
  });
});

describe("Agent history query", () => {
  it("paginates older owned records by title and time, including Space role and location", async () => {
    const source = pages(Array.from({ length: 45 }, (_, index) => item(`s-${index}`, "agt_one", "spc_work")));
    const first = await queryAgentHistory("/data", source, "agt_one");
    expect(first.items).toHaveLength(20);
    expect(first.nextCursor).toBe("s-19");
    const second = await queryAgentHistory("/data", source, "agt_one", { after: first.nextCursor });
    expect(second.items[0].sessionId).toBe("s-20");
    expect(second.items[0]).toMatchObject({ transcriptPath: join("/data", "sessions", "s-20", "transcript.md"), ownerAgentId: "agt_one", space: { spaceId: "spc_work", role: "worker" } });
    const match = await queryAgentHistory("/data", source, "agt_one", { query: "TITLE s-44", updatedAfter: "2026-12-03T00:00:00Z", updatedBefore: "2026-12-05T00:00:00Z" });
    expect(match.items.map(item => item.sessionId)).toEqual(["s-44"]);
    expect(match.nextCursor).toBeUndefined();
    expect((await queryAgentHistory("/data", source, "agt_one", { updatedAfter: "2026-12-04T00:00:00Z" })).items).toEqual([]);
    await expect(queryAgentHistory("/data", source, "agt_one", { limit: 0 })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(queryAgentHistory("/data", source, "agt_one", { updatedAfter: "bad date" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });

  it("never returns a foreign Agent and bounds sparse searches to 500 summaries", async () => {
    const source = pages(Array.from({ length: 1_000 }, (_, index) => item(`s-${index}`, index === 0 ? "agt_two" : "agt_one")));
    expect((await queryAgentHistory("/data", source, "agt_one", { query: "s-0" })).items).toEqual([]);
    expect(source.listByAgent).toHaveBeenCalledTimes(5);
    const page = await queryAgentHistory("/data", source, "agt_one", { query: "not found" });
    expect(page.nextCursor).toBe("s-499");
    const resumed = await queryAgentHistory("/data", source, "agt_one", { after: page.nextCursor, query: "s-999" });
    expect(resumed.items.map(item => item.sessionId)).toEqual(["s-999"]);
  });

  it("binds the tool executor to its caller's session and returns structured failures", async () => {
    const queryOwnSessions = vi.fn(async () => ({ items: [] }));
    const executor = createAgentHistoryExecutor({ queryOwnSessions });
    expect(AGENT_HISTORY_TOOL.name).toBe("session_history");
    expect(AGENT_HISTORY_TOOL.inputSchema.properties).not.toHaveProperty("agentId");
    const result = await executor.execute({ query: "Title" }, { sessionId: "caller" });
    expect(result.status).toBe("completed");
    expect(queryOwnSessions).toHaveBeenCalledWith("caller", { query: "Title" });
    expect(await executor.execute({ query: 3 }, { sessionId: "caller" })).toMatchObject({ status: "failed", failure: { code: "INVALID_ARGUMENT" } });
  });
});

it("keeps history prompts stable across activity, switching only with the next Harness", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "own-history-")); roots.push(dataRoot);
  const root = await createCordisRoot();
  const extensions = new PromptExtensionRegistry();
  const records = Array.from({ length: 30 }, (_, index) => item(`own-${index}`, "agt_one", "spc_work"));
  const sessions = pages(records);
  const sessionsOf = vi.fn(async () => records);
  let owner: string | undefined;
  root.context.provide?.("context.texts", new ContextTextRegistry());
  root.context.provide?.("actspace.host.session", { dataRoot });
  root.context.provide?.("actspace.host.prompt", { extensions });
  root.context.provide?.("session.runtime", { ...sessions, getOpen: () => ({ header: { lineage: null }, journal: { project: (_: symbol, initial: () => unknown, reduce: (state: unknown, event: unknown) => unknown) => reduce(initial(), { type: "session/agent-set", data: { ownerAgentId: owner } }) } }) });
  root.context.provide?.("session.storage", { inspect: async () => ({ header: null, events: [] }), listSessionIds: async () => [] });
  root.context.provide?.("space.roster", { ownerOf: () => owner ?? undefined, sessionsOf });
  await root.mount("transcript-test", ({ context }) => apply(context!));
  const service = root.getService<SessionTranscriptService>("session.transcript")!;
  try {
    emitNotification(root.context, "session/created", { sessionId: "worker" });
    const source = extensions.list("worker", "main:worker", "main")[0];
    const context = { request: { sessionId: "worker" }, status: { plugins: { "actspace.loop": { mode: "agent" } } } };
    const prompt = async () => {
      const writes: unknown[] = [];
      await source.get(context as never, ((value: unknown) => writes.push(value)) as never);
      return JSON.stringify(writes);
    };
    const base = await prompt();
    expect(base).toContain(`system/${PROMPT_ID}`);
    expect(base).toContain("<session-id>");
    await expect(service.queryOwnSessions("worker")).rejects.toMatchObject({ code: "NOT_GLOBAL" });
    owner = "agt_main";
    expect(await prompt()).toBe(base);
    await expect(service.queryOwnSessions("worker")).rejects.toMatchObject({ code: "NOT_GLOBAL" });

    const turn = (type: "turn/start" | "turn/end") => emitNotification(root.context, "session/event", { type }, { sessionId: "worker" });
    turn("turn/start");
    expect(service.turnOwner("worker")).toBe("agt_main");
    owner = "agt_one";
    expect(await prompt()).toBe(base);
    await expect(service.queryOwnSessions("worker")).rejects.toMatchObject({ code: "NOT_GLOBAL" });
    turn("turn/end");
    expect(service.turnOwner("worker")).toBeUndefined();
    turn("turn/start");
    expect(service.turnOwner("worker")).toBe(owner);
    const owned = await prompt();
    expect(owned).toContain(OWN_HISTORY_PROMPT_ID);
    expect(owned).toContain("session_history");
    expect(owned).not.toMatch(/own-0|Title|2026-12-04|transcript\.md|<session-id>|variables/);
    records[0] = { ...records[0]!, updatedAt: "2026-12-19T01:00:00Z" };
    records.push(item("foreign", "agt_two"));
    expect(await prompt()).toBe(owned);
    expect(sessionsOf).not.toHaveBeenCalled();
    expect(sessions.listByAgent).not.toHaveBeenCalled();
    const page = await service.queryOwnSessions("worker", { after: "own-19" });
    expect(page.items).toHaveLength(10);
    expect(page.items.every(record => record.ownerAgentId === "agt_one")).toBe(true);
    expect(sessions.listByAgent).toHaveBeenCalledWith("agt_one", expect.anything());
  } finally { await root.dispose(); }
});

it("inventory preserves Agent ownership and both Space roles without filtering Space sessions", () => {
  const worker = item("worker", "agt_one", "spc_work");
  const coordinator = { ...item("coordinator"), ownerAgentId: undefined, space: { spaceId: "spc_work", role: "coordinator" as const } };
  const rows = sessionInventory("/data", [worker, coordinator]).trim().split("\n").map(line => JSON.parse(line));
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ id: "worker", ownerAgentId: "agt_one", space: { spaceId: "spc_work", role: "worker" } });
  expect(rows[1]).toMatchObject({ id: "coordinator", space: { spaceId: "spc_work", role: "coordinator" } });
});
