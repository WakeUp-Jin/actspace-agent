import { expect, it } from "vitest";
import { Worker } from "node:worker_threads";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSessionHeader } from "@actspace/session-journal";

it("真实 JSONL 工程师会话保留分类，目录、投影和 fallback 都在 LIMIT 前隐藏", async () => {
  const { JsonlQueryReader } = await import(new URL("../../../../session/session-persistence-jsonl/dist/query-reader.js", import.meta.url).href);
  const reader = new JsonlQueryReader();
  const root = await mkdtemp(join(tmpdir(), "engineer-list-"));
  const worker = new Worker(new URL("../../dist/usage-read-model-worker.js", import.meta.url), { workerData: { dataRoot: root } });
  let sequence = 0;
  const send = (message: Record<string, unknown>) => new Promise<any>((resolve, reject) => {
    const id = String(++sequence);
    const timer = setTimeout(() => { cleanup(); reject(new Error("统计查询超时")); }, 10_000);
    const cleanup = () => { clearTimeout(timer); worker.off("message", reply); worker.off("error", fail); };
    const fail = (error: Error) => { cleanup(); reject(error); };
    const reply = (value: any) => { if (value.id !== id || value.heartbeat) return; cleanup(); value.ok ? resolve(value.result) : reject(new Error(value.error)); };
    worker.on("message", reply); worker.once("error", fail); worker.postMessage({ ...message, id });
  });
  try {
    const rows = [];
    for (let i = 0; i < 30; i++) {
      const engineer = i < 15;
      const sessionId = i === 27 || i === 28 ? "hand_" + String(i).repeat(16)
        : `${engineer ? "a-engineer" : "z-user"}-${String(i).padStart(2, "0")}`;
      const workspaceRoot = i === 28 ? "/x-hidden" : i === 16 ? "/y" : "/w";
      const header = createSessionHeader({ sessionId, cwd: workspaceRoot, createdAt: "2026-12-01T00:00:00Z", lineage: null, ...(engineer ? { harnessEngineer: { runId: "r" } } : {}), createdWith: { profileId: "test", runtimeContractVersion: "v2", manifestDigest: "test", plugins: [], codecSetDigest: "test" } });
      const file = join(root, `${sessionId}.jsonl`);
      const titleEvent = { recordKind: "event", seq: 0, type: "session/title-set", eventVersion: 1, criticality: "required", time: header.createdAt, source: { ownerPluginId: "test" }, provenance: { sourceEventSeqs: [], contributorIds: [], runtimeSelectionSeq: null }, data: { title: "needle" }, surface: null };
      await writeFile(file, JSON.stringify(header) + "\n" + JSON.stringify(titleEvent) + "\n");
      const source = await reader.source(file, sessionId);
      expect(source.header.harnessEngineer).toEqual(header.harnessEngineer);
      rows.push({ sessionId, title: "needle", revision: -1, createdAt: header.createdAt, updatedAt: header.createdAt, workspaceRoot, pinned: false, archived: false, accessState: "read-write", isChildSession: false, agentRunCount: 0, harnessEngineer: source.header.harnessEngineer, querySource: source });
    }
    await send({ type: "sync", sources: [], catalog: rows });
    const check = async (fallback: boolean) => {
      const query = (input: unknown) => send(fallback ? { type: "catalog-fallback-query", input } : { type: "query", request: "sessions", input });
      const page = await query({ workspaceRoot: "/w" });
      const all = await query({});
      expect(all.groups.map((group: { workspaceRoot: string }) => group.workspaceRoot)).toEqual(["/w", "/y"]);
      expect(all.groups[0].hasMore).toBe(true);
      expect(all.items).toHaveLength(11);
      expect(all.items.every((item: {id:string}) => item.id.startsWith("z-user"))).toBe(true);
      expect(page.items).toHaveLength(10);
      expect(page.groups[0].hasMore).toBe(true);
      expect(page.items.every((item: any) => item.id.startsWith("z-user"))).toBe(true);
      const found = await query({ search: "needle", limit: 5 });
      expect(found.items).toHaveLength(5);
      expect(found.items.every((item: any) => item.id.startsWith("z-user"))).toBe(true);
      expect(found.nextCursor).toBeDefined();
      const ids = rows.filter(row => row.sessionId.startsWith("z-user")).map(row => row.sessionId);
      for (const limit of [1, 10]) {
        const seen: string[] = [];
        let after: string | undefined;
        do {
          const result = await query({ search: "needle", limit, after });
          seen.push(...result.items.map((item: { id: string }) => item.id));
          after = result.nextCursor;
        } while (after && seen.length <= ids.length);
        expect(seen).toEqual(ids);
        expect(after).toBeUndefined();
      }
    };
    await check(false);
    await send({ type: "harness-query", input: { requestId: "r", kind: "options", filter: { range: "total", sessionKind: "all" } } });
    const db = new DatabaseSync(join(root, "cache/usage-read-model.sqlite"), { readOnly: true });
    try { expect(db.prepare("SELECT COUNT(*) AS n FROM harness_session_meta WHERE kind='harness-engineer'").get()).toMatchObject({ n: 15 }); } finally { db.close(); }
    await send({ type: "catalog-fallback-begin" });
    // 只保留查询源头上的标记，验证日志投影也能保留它。
    for (const row of rows) await send({ type: "catalog-fallback-append", row: { ...row, harnessEngineer: undefined }, events: [{ seq: 0, type: "session/title-set", time: row.createdAt, data: { title: "needle" } }], first: true });
    await check(true);
    await send({ type: "catalog-fallback-end" });
  } finally { await worker.terminate(); await reader.close(); await rm(root, { recursive: true, force: true }); }
}, 30_000);
