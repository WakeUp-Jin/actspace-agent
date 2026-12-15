import { expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import { HARNESS_STATS_QUERY_KINDS } from "@actspace/shared";
const BASE = Date.parse("2026-10-30T08:00:00.000Z");
const TOOLS = [{ name: "read_file", pluginId: "x", description: "Read a file from the workspace.", inputSchema: { type: "object", properties: { path: { type: "string" } } } }, { name: "bash", pluginId: "x", description: "Run a shell command.", inputSchema: {} }];
function journal(): SessionEventEnvelopeV1[] {
  let seq = 0;
  const events: SessionEventEnvelopeV1[] = [];
  const e = (type: string, data: Record<string, unknown>) => {
    const current = seq++;
    events.push({ recordKind: "event", seq: current, type, eventVersion: 1, criticality: "required", time: new Date(BASE + current * 1000).toISOString(), source: { ownerPluginId: "@actspace/core" }, data, surface: null, provenance: { sourceEventSeqs: [], contributorIds: [] } } as unknown as SessionEventEnvelopeV1);
    return current;
  };
  const time = (offset: number) => new Date(BASE + offset * 1000).toISOString();
  e("plugin/actspace.agent-service/run", { op: "start", runId: "run1", harness: { harnessId: "main", revision: 3 }, configuration: { model: "m1", selectedSkillIds: ["writer"] } });
  e("turn/start", { turnId: "t1", agentRunId: "run1", mode: "agent" });
  e("step/start", {});
  e("request/header", { requestId: "q1", turnId: "t1", model: "m1" });
  // 提示词、工具各一条，只在变化时写；request/context 只留小字段（agent-spec-request-record.md）。
  e("request/system-prompt", { requestId: "q1", turnId: "t1", stepId: "s1", digest: "p1", contributorProvenance: [], sections: [{ owner: "actspace.context-system", id: "core", order: 0, content: "core prompt" }],
    modelFacts: [{ owner: "actspace.context-skills", id: "core/skills-catalog", order: 0, content: [{ id: "writer", location: "/skills/writer/SKILL.md", source: "user" }] }] });
  e("request/tools", { requestId: "q1", turnId: "t1", stepId: "s1", digest: "t1", tools: TOOLS });
  e("request/context", { requestId: "q1", snapshot: { schemaVersion: 3, contextModel: { contextWindow: 1000 } } });
  e("assistant/message", { requestId: "q1", usage: { inputTokens: 100, cacheReadTokens: 300 } });
  e("plugin/actspace.context/state", { op: "fact", paths: [{ path: "/w/a.ts", read: true }] });
  e("tool/call", { callId: "c1", name: "read_file", requestId: "q1", turnId: "t1", args: { path: "/skills/writer/SKILL.md" } });
  const firstOutput = e("tool/result", { callId: "c1", status: "completed", modelOutput: [{ type: "text", text: "x".repeat(400) }], detail: [{ label: "actspace.context.file", value: { path: "/skills/writer/SKILL.md", kind: "file", operation: "read" } }] });
  e("tool/call", { callId: "c2", name: "read_file", requestId: "q1", turnId: "t1", args: { path: "/skills/writer/SKILL.md" } });
  e("tool/result", { callId: "c2", status: "failed", failure: { code: "io" }, modelOutput: [] });
  e("tool/call", { callId: "c3", name: "bash", requestId: "q1", turnId: "t1", args: { command: "ls", sandbox_permissions: "require_escalated" } });
  e("permission/asked", { requestId: "p1", callId: "c3", requestedAt: time(100) });
  e("permission/decided", { requestId: "p1", kind: "once", decidedAt: time(102) });
  e("background/task", { op: "start", taskId: "bg1", callId: "c3", kind: "bash", startedAt: time(14) });
  e("tool/result", { callId: "c3", status: "completed", modelOutput: [{ type: "text", text: "started" }], detail: [{ label: "environment", value: { sandboxed: false } }] });
  e("background/task", { op: "settle", taskId: "bg1", status: "completed", endedAt: time(30), delivery: "notify" });
  e("compaction/start", { compactionId: "k1" });
  e("surface/replaced", { compactionId: "k1", sourceEventSeqs: [firstOutput] });
  e("compaction/end", { compactionId: "k1", trigger: "auto", beforeTokens: 900, afterTokens: 300, durationMs: 1200 });
  e("step/start", {});
  e("plugin/actspace.context/state", { op: "fact", paths: [{ path: "/w/a.ts", read: true }] });
  e("delegation/requested", { invocationId: "i1", presetId: "explore", childSessionId: "child1" });
  e("delegation/child-terminal", { invocationId: "i1", childSessionId: "child1", presetId: "explore", status: "completed", text: "y".repeat(80), durationMs: 5000, toolUseCount: 3 });
  e("turn/end", { turnId: "t1", reason: "completed" });
  e("plugin/actspace.agent-service/run", { op: "finish", runId: "run1" });
  return events;
}

it("同一数据目录的使用统计、七类 Harness 查询和上下文历史与搬迁前逐字段一致", async () => {
  const path = "../";
  const load = (name: string) => import(`${path}${name}.js`);
  const schema = await load("usage-read-model-schema");
  const usage = await load("usage-journal-projection");
  const write = await load("usage-activity-write");
  const harness = await load("harness-stats-projection");
  const meta = await load("harness-stats-archive");
  const ingest = await load("harness-stats-runtime-ingest");
  const hq = await load("harness-stats-query");
  const uq = await load("usage-activity-query");
  const cp = await load("context-history-projection");
  const cq = await load("context-history-query");
  const root = mkdtempSync(join(tmpdir(), "stats-parity-"));
  const db = new DatabaseSync(":memory:");
  try {
    schema.createReadModelSchema(db);
    mkdirSync(join(root, "harness/stats"), { recursive: true });
    writeFileSync(join(root, "harness/stats/2026-10.jsonl"), JSON.stringify({ v: 1, t: "inventory", at: "2026-10-30T08:00:00.000Z", revision: "main@3", plugin: "tools-runtime", source: "builtin", provides: ["tools.runtime"], loadMs: 3, ok: true, error: null }) + "\n");
    for (const id of ["main", "child", "side"]) {
      const events = journal();
      const file = join(root, `${id}.jsonl`);
      writeFileSync(file, events.map(event => JSON.stringify(event)).join("\n") + "\n");
      const rows = readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line));
      db.prepare("INSERT INTO session_catalog(session_id,title,revision,created_at,updated_at,workspace_root,is_child_session,side_chat_parent_id) VALUES(?,?,?,?,?,?,?,?)").run(id,id,events.length-1,"2026-10-30T08:00:00Z","2026-10-30T08:10:00Z","/w",id === "child" ? 1 : 0,id === "side" ? "main" : null);
      const source = { sessionId: id, title: id, workspaceRoot: "/w", throughJournalSeq: events.length - 1 };
      await usage.projectUsageJournalBatch(db, source, rows, async (activities: unknown[]) => write.insertUsageActivities(db, { ...source, rows: activities }));
      harness.projectHarnessJournalBatch(db, id, rows);
      await cp.commitContextBatch(db, { header: { sessionId: id, createdAt: "2026-10-30T08:00:00Z", createdWith: { profileId: "p", presetId: "actspace.agent" } }, throughSeq: events.length - 1, stamp: "s" }, rows, "end", true, true, true, async () => {});
    }
    meta.refreshHarnessSessionMeta(db);
    ingest.ingestHarnessRuntimeFiles(db, root);
    const now = new Date(BASE + 86_400_000);
    const output: unknown[] = [];
    for (const range of ["day", "week", "month", "total"]) {
      for (const sessionKind of ["main", "child", "side", "all"]) for (const kind of HARNESS_STATS_QUERY_KINDS) output.push(hq.queryHarnessStats(db, { requestId: "r", kind, filter: { range, sessionKind } }, now));
      for (const scope of ["global", "session"]) {
        const snapshot = uq.queryUsageActivity(db, { scope, sessionId: "main", range, requestRowsPage: { page: 1 } }, false, now);
        // The pre-migration sample has no priced child requests. Check the added count
        // separately and keep comparing every historical field to the original fixture.
        for (const row of snapshot?.subagents ?? []) {
          expect(row.knownCostRequestCount).toBe(0);
          delete row.knownCostRequestCount;
        }
        output.push(snapshot);
      }
    }
    for (const id of ["main", "child", "side"]) {
      const result = cq.queryContextHistory(db, id);
      if (result) result.generation = "固定的索引代次";
      output.push(result);
    }
    const fixture = new URL("./fixtures/before-move.json", import.meta.url);
    expect(JSON.parse(JSON.stringify(output))).toEqual(JSON.parse(readFileSync(fixture, "utf8")));
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
}, 30_000);
