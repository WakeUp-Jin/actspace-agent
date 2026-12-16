// @vitest-environment node
import { expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import type { SessionQuerySource } from "@actspace/session-storage";
import { queryUsageActivity } from "../usage-activity-query.js";
import { createReadModelSchema } from "../usage-read-model-schema.js";
import { UsageCatalogFallback } from "../usage-catalog-fallback.js";
import { projectQueryCatalog } from "../usage-catalog-projection.js";
import { commitJournalBatch, resumableState } from "../read-model-sync.js";

vi.mock("node:worker_threads", () => ({ workerData: { dataRoot: "/unused-space-test" }, parentPort: null }));
import { addOwnershipColumns, sessionPage } from "../usage-read-model-worker.js";

const at = "2026-12-04T00:00:00Z";
const source = (sessionId: string, space?: SessionQuerySource["header"]["space"]): SessionQuerySource => ({ header: { sessionId, createdAt: at, cwd: "/w", lineage: null, ...(space ? { space } : {}), createdWith: { profileId: "test" } }, throughSeq: 0, stamp: sessionId });
const row = (querySource: SessionQuerySource) => ({ sessionId: querySource.header.sessionId, title: "needle", revision: 0, createdAt: at, updatedAt: at, workspaceRoot: "/w", pinned: false, archived: false, accessState: "read-write", isChildSession: false, agentRunCount: 0, querySource });
const event = (seq: number, ownerAgentId: string | null): SessionEventEnvelopeV1 => ({ recordKind: "event", seq, type: "session/agent-set", eventVersion: 1, time: at, criticality: "required", source: { ownerPluginId: "@actspace/core" }, provenance: { sourceEventSeqs: [], contributorIds: [], runtimeSelectionSeq: null }, surface: null, data: { ownerAgentId } });

it("keeps list order on shutdown both within a rebuild and across an incremental batch", () => {
  const fallback = new UsageCatalogFallback();
  try {
    const first = source("first");
    const seed = { ...event(1, null), type: "session/end-seed", time: "2026-12-06T00:00:00Z", data: { sessionId: "first", lastSeq: 0 } };
    fallback.append(row(first), [event(0, "agt_first")], true);
    fallback.append(row(source("second")), [{ ...event(0, "agt_second"), time: "2026-12-05T00:00:00Z" }], true);
    const order = () => sessionPage(fallback.database, {}).items.map(item => item.id);
    expect(order()).toEqual(["second", "first"]);
    projectQueryCatalog(fallback.database, first, [seed], false);
    expect(order()).toEqual(["second", "first"]);
    projectQueryCatalog(fallback.database, first, [event(0, "agt_first"), seed], true);
    expect(order()).toEqual(["second", "first"]);
  } finally { fallback.close(); }
});

it("rebuilds a legacy activity timestamp once without losing the usage cursor", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    createReadModelSchema(db);
    const querySource = source("old");
    const batch = { source: { sessionId: "old", title: null, workspaceRoot: null, throughJournalSeq: 0, querySource },
      events: [event(0, "agt_one")], cursor: "pos", first: true, final: true, reset: true };
    await commitJournalBatch(db, batch, async () => {});
    expect(resumableState(db, "old", true).cursor).toBe("pos");
    db.exec("UPDATE session_catalog SET updated_at='2026-12-07' WHERE session_id='old'");
    db.exec("DELETE FROM index_state WHERE key='catalog-projector:old'");
    expect(resumableState(db, "old", true).cursor).toBeUndefined();
    expect(resumableState(db, "old", false).cursor).toBe("pos");
    await commitJournalBatch(db, { ...batch, catalogOnly: true }, async () => {});
    expect(resumableState(db, "old", true).cursor).toBe("pos");
    expect(sessionPage(db, {}).items[0].updatedAt).toBe(new Date(at).toISOString());
    expect(resumableState(db, "old", false).cursor).toBe("pos");
  } finally { db.close(); }
});

it("会话搜索识别连续中文词的前缀，带引号时按完整词匹配", () => {
  const fallback = new UsageCatalogFallback();
  try {
    fallback.append({ ...row(source("cn")), title: "蓝桐验收计划", pinned: true, querySource: undefined }, [], true);
    fallback.database.prepare("INSERT INTO session_excerpt_search(session_id,event_seq,content) VALUES(?,?,?)")
      .run("cn", 3, "队列验收一：重启后继续");
    const search = (search: string) => sessionPage(fallback.database, { search }).items.map(item => item.id);
    expect(search("蓝桐")).toEqual(["cn"]);
    expect(search("队列验收")).toEqual(["cn"]);
    expect(search("队列 重启")).toEqual(["cn"]);
    expect(search('"队列验收"')).toEqual([]);
    expect(search('"队列验收一"')).toEqual(["cn"]);
    expect(search("队列 OR 未命中")).toEqual([]);
    expect(sessionPage(fallback.database, { search: "蓝桐", pinned: false }).items).toEqual([]);
  } finally { fallback.close(); }
});

it("会话分页和单会话统计用同一占位标题，保留已保存的同名标题", () => {
  const fallback = new UsageCatalogFallback();
  try {
    for (const [sessionId, title] of [["a", null], ["b", "New chat"]] as const) {
      fallback.append({ ...row(source(sessionId)), querySource: undefined, title }, [], true);
      expect(queryUsageActivity(fallback.database, { sessionId }, true)?.title).toBe(title ?? "新会话");
    }
    expect(sessionPage(fallback.database, {}).items).toMatchObject([{ id: "a", title: "新会话" }, { id: "b", title: "New chat" }]);
    expect(fallback.database.prepare("SELECT title FROM session_catalog WHERE session_id='a'").get()).toEqual({ title: null });
  } finally { fallback.close(); }
});

it("projects the latest owner, null reset, and Space identity on both durable and fallback catalogs", () => {
  const fallback = new UsageCatalogFallback();
  try {
    const worker = source("worker", { spaceId: "spc_test", role: "worker" });
    fallback.append(row(worker), [event(0, "agt_one"), event(1, "agt_two")], true);
    expect(fallback.database.prepare("SELECT owner_agent_id,space_id FROM session_catalog WHERE session_id='worker'").get()).toEqual({ owner_agent_id: "agt_two", space_id: "spc_test" });
    expect(fallback.database.prepare("SELECT value FROM index_state WHERE key='space-role:worker'").get()).toEqual({ value: "worker" });
    projectQueryCatalog(fallback.database, worker, [event(2, null)], false);
    expect(fallback.database.prepare("SELECT owner_agent_id,space_id FROM session_catalog WHERE session_id='worker'").get()).toEqual({ owner_agent_id: null, space_id: "spc_test" });
    projectQueryCatalog(fallback.database, worker, [], true);
    expect(fallback.database.prepare("SELECT owner_agent_id FROM session_catalog WHERE session_id='worker'").get()).toEqual({ owner_agent_id: null });
  } finally { fallback.close(); }
});

it("excludes both Space roles before SQL grouping, page limits, cursors and search", () => {
  const fallback = new UsageCatalogFallback();
  try {
    for (let i = 0; i < 15; i++) fallback.append(row(source(`a-space-${i}`, { spaceId: "spc_test", role: i === 0 ? "coordinator" : "worker" })), [], true);
    for (let i = 0; i < 12; i++) fallback.append({ ...row(source(`z-user-${String(i).padStart(2, "0")}`)), querySource: undefined, ownerAgentId: "agt_user" }, [], true);
    const page = sessionPage(fallback.database, {});
    expect(page.items).toHaveLength(10);
    expect(page.items.every(item => item.id.startsWith("z-user-") && item.ownerAgentId === "agt_user")).toBe(true);
    expect(page.groups).toEqual([{ workspaceRoot: "/w", pinned: false, hasMore: true }]);
    expect(sessionPage(fallback.database, { after: page.items.at(-1)!.id }).items).toHaveLength(2);
    const found = sessionPage(fallback.database, { search: "needle", limit: 5 });
    expect(found.items).toHaveLength(5);
    expect(found.items.every(item => item.id.startsWith("z-user-"))).toBe(true);
    expect(found.nextCursor).toBeDefined();
  } finally { fallback.close(); }
});

it("adds nullable columns to old published and in-flight tables without a schema reset", () => {
  const db = new DatabaseSync(":memory:");
  try {
    createReadModelSchema(db);
    db.prepare("INSERT INTO session_catalog(session_id,revision,title) VALUES('legacy',0,'kept')").run();
    for (const table of ["session_catalog", "building_catalog_session_catalog", "building_usage_session_catalog"]) {
      db.exec(`ALTER TABLE ${table} DROP COLUMN owner_agent_id; ALTER TABLE ${table} DROP COLUMN space_id`);
    }
    addOwnershipColumns(db);
    addOwnershipColumns(db); // Restarting again is harmless.
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 20 });
    expect(db.prepare("SELECT title,owner_agent_id,space_id FROM session_catalog WHERE session_id='legacy'").get()).toEqual({ title: "kept", owner_agent_id: null, space_id: null });
    expect(sessionPage(db, {}).items[0]).toMatchObject({ id: "legacy", title: "kept" });
    expect(sessionPage(db, {}).items[0]).toHaveProperty("ownerAgentId", "agt_main");
    expect(sessionPage(db, {}).items[0]).not.toHaveProperty("space");
    for (const table of ["building_catalog_session_catalog", "building_usage_session_catalog"]) expect(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name)).toEqual(expect.arrayContaining(["owner_agent_id", "space_id"]));
  } finally { db.close(); }
});

it("counts actual starts, never a repeated restart notice as another user input", () => {
  const fallback = new UsageCatalogFallback();
  try {
    const session = source("proxy");
    const entry = (seq: number, type: string, data: Record<string, string>) =>
      ({ ...event(seq,null), type: "plugin/actspace.agent-service/" + type, data: {sessionId:"proxy", ...data} });
    fallback.append(row(session), [
      entry(0,"task",{op:"accept",taskId:"a"}), entry(1,"run",{op:"start",taskId:"a",runId:"1"}),
      entry(2,"task",{op:"restart",taskId:"b",continuationOf:"a"}),
    ],true);
    const starts = () => fallback.database.prepare("SELECT trigger,run_id,parent_task_id FROM catalog_run_triggers WHERE run_id IS NOT NULL ORDER BY run_id").all();
    expect(starts()).toHaveLength(1);
    const start = entry(3,"run",{op:"start",taskId:"b",runId:"2"});
    for (let i=0;i<2;i++) projectQueryCatalog(fallback.database, session, [start], false);
    expect(starts()).toEqual([{trigger:"user",run_id:"1",parent_task_id:null},{trigger:"wake",run_id:"2",parent_task_id:"a"}]);
  } finally { fallback.close(); }
});
