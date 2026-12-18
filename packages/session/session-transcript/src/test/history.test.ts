import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import { backfillTranscripts, sessionInventory } from "../history.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

it("清单保留四种会话的元数据、轮数、路径和更新边界，排除工程师会话", () => {
  const at = "2026-12-01T00:00:00Z";
  const item = (sessionId: string, extra: Partial<RuntimeSessionListItem> = {}): RuntimeSessionListItem => ({
    sessionId, createdAt: at, updatedAt: at, workspaceRoot: "/repo", profileId: "test", agentForm: "agent",
    agentFormId: "actspace.main", agentMode: "agent", agentModeRevision: 0, accessState: "read-write",
    metadata: { title: "标题\n换行", pinned: false, archived: true }, lineage: null, completedTurnCount: 3, ...extra,
  });
  const sessions = [item("main"), item("fork", { lineage: { origin: "fork" }, updatedAt: "2026-12-02T00:00:00Z" }),
    item("side", { lineage: { origin: "side-chat" } }), item("child", { lineage: { origin: "delegation" } }),
    item("engineer", { harnessEngineer: { runId: "r1" } })];
  const rows = sessionInventory("/data", sessions, at).trim().split("\n").map(line => JSON.parse(line));
  expect(rows.map(row => row.id)).toEqual(["main", "fork", "side", "child"]);
  expect(rows.map(row => row.kind)).toEqual(["主会话", "分叉", "侧边对话", "委派子会话"]);
  expect(rows.map(row => row.updatedSinceLastRun)).toEqual([false, true, false, false]);
  expect(rows[0]).toMatchObject({ title: "标题\n换行", createdAt: at, updatedAt: at, workspaceRoot: "/repo", turnCount: 3, transcriptPath: join("/data", "sessions", "main", "transcript.md") });
  expect(JSON.parse(sessionInventory("/data", [sessions[0]])).updatedSinceLastRun).toBe(true);
  expect(sessionInventory("/data", [sessions[4]])).toBe("");
});

it("批量补生成串行执行，每个会话之间让出事件循环", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "history-backfill-")); roots.push(dataRoot);
  for (const id of ["a", "b", "c"]) {
    await mkdir(join(dataRoot, "sessions", id), { recursive: true });
    await writeFile(join(dataRoot, "sessions", id, "journal.jsonl"), "header\n");
  }
  let active = false;
  let yielded = true;
  const generated = await backfillTranscripts(dataRoot, { render: async () => {
    expect(active).toBe(false);
    expect(yielded).toBe(true);
    active = true; yielded = false;
    setImmediate(() => { yielded = true; });
    await Promise.resolve();
    active = false;
  } });
  expect([...generated].sort()).toEqual(["a", "b", "c"]);
  expect(await backfillTranscripts(join(dataRoot, "absent"), { render: async () => { throw new Error("不应调用"); } })).toEqual([]);
});

it("inventory exports the actual last requested model and leaves unrequested sessions empty", async () => {
  const { readFile } = await import("node:fs/promises");
  const { CordisContextClass } = await import("@actspace/cordis-adapter");
  const { SessionTranscriptService } = await import("../plugin.js");
  const root = await mkdtemp(join(tmpdir(), "inventory-model-")); roots.push(root);
  const ctx = new CordisContextClass();
  ctx.provide("session.storage", { inspect: async (id: string) => ({ header: null, events: id === "used" ? [
    { type: "request/header", data: { model: "old-model" } },
    { type: "request/header", data: { model: "actual-model" } },
  ] : [] }) });
  ctx.provide("session.runtime", { getOpen: () => undefined });
  const service = new SessionTranscriptService(ctx, root);
  const session = (sessionId: string) => ({ sessionId, metadata: { title: null }, createdAt: "2026-12-01", updatedAt: "2026-12-01", workspaceRoot: "/repo", lineage: null }) as RuntimeSessionListItem;
  try {
    const path = join(root, "inventory.jsonl");
    await service.writeInventory(path, [session("used"), session("unused")]);
    const rows = (await readFile(path, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    expect(rows.map(row => row.model)).toEqual(["actual-model", ""]);
  } finally { await service.dispose(); await ctx.fiber.dispose(); }
});
