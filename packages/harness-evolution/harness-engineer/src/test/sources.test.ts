import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ContextTextRegistry } from "@actspace/context-texts";
import { contextSource, historySource, InputSourceRegistry, metricsSource, sessionsOfTarget, sessionsSource } from "../sources.js";
import { tempRoot } from "./helpers.js";

const signal = new AbortController().signal;
const context = async (previousRunStartedAt?: string) => { const dir = await tempRoot(); return { runId: "r", runDir: dir, dataRoot: dir, signal, ...(previousRunStartedAt ? { previousRunStartedAt } : {}) }; };

const session = (sessionId: string, updatedAt: string, harnessEngineer?: { runId: string }) => ({ sessionId, updatedAt, ...(harnessEngineer ? { harnessEngineer } : {}) }) as never;

describe("input sources", () => {
  it("counts the default Agent once in the base inventory",()=>{
    const main = {sessionId:"primary",ownerAgentId:"agt_main"};
    const other = {sessionId:"other",ownerAgentId:"other"};
    const sessions=[main,other] as Parameters<typeof sessionsOfTarget>[0];
    expect(sessionsOfTarget(sessions,undefined)).toEqual([main]);
    expect(sessionsOfTarget(sessions,"agt_main")).toEqual([main]);
    expect(sessionsOfTarget(sessions,"other")).toEqual([other]);
  });
  it("sessions: backfills the transcripts, writes the inventory without the engineer's own sessions, counts the new ones", async () => {
    const written: unknown[][] = [];
    const source = sessionsSource({
      transcripts: () => ({ backfill: async () => ["a", "b"], writeInventory: async (...args) => { written.push(args); } }),
      listSessions: async () => [session("a", "2026-12-01T00:00:00Z"), session("b", "2026-12-02T00:00:00Z"), session("eng", "2026-12-02T00:00:00Z", { runId: "r0" })],
    });
    const ctx = await context("2026-12-01T12:00:00Z");
    const text = await source.overview(ctx);
    expect(text).toContain("会话数：2");
    expect(text).toContain("之后有更新的新会话：1");
    expect(text).toContain("补生成了 2 份");
    expect(text).toContain("sessions-inventory.jsonl");
    expect(written).toHaveLength(1);
    expect(written[0]![0]).toBe(join(ctx.runDir, "sessions-inventory.jsonl"));
    expect(written[0]![2]).toBe("2026-12-01T12:00:00Z");
    expect(source.access).toContain("transcriptPath");
  });

  it("sessions: a missing transcript service is an error, not an empty overview", async () => {
    const source = sessionsSource({ transcripts: () => undefined, listSessions: async () => [] });
    await expect(source.overview(await context())).rejects.toThrow("transcript");
  });

  it("metrics: writes the 7-day and 30-day numbers and the flags, and points at harness_stats", async () => {
    const metrics = { requests: 120, avgContextTokens: 54321.4, fixedOverheadTokens: 9000, cacheBrokenRate: 0.123, toolCalls: 300, toolFailureRate: 0.05, topFailedTool: { name: "bash", failed: 9 }, repeatRate: null, truncateRate: 0.34, compactions: 4, rereadRate: 0.2 };
    const queryHarnessStats = vi.fn(async ({ filter }: { filter: { range: string } }) => ({
      sync: { phase: "idle" as const, completedSessions: 1, totalSessions: 1 },
      data: { kind: "overview" as const, value: { current: "main@7", previous: null, previousMetrics: null, metrics: filter.range === "week" ? metrics : null, flags: [{ level: "warn", title: "bash 输出太长", detail: "占 34% 上下文" }] } },
    }));
    const source = metricsSource({ stats: () => ({ queryHarnessStats } as never) });
    const text = await source.overview(await context());
    expect(queryHarnessStats.mock.calls.map((call) => call[0].filter)).toEqual([{ range: "week", sessionKind: "main", agentId: "main" }, { range: "month", sessionKind: "main", agentId: "main" }]);
    expect(text).toContain("近 7 天");
    expect(text).toContain("近 30 天");
    expect(text).toContain("请求数：120");
    expect(text).toContain("平均上下文 token：54321");
    expect(text).toContain("工具失败率：5.0%");
    expect(text).toContain("bash（9 次）");
    expect(text).toContain("[warn] bash 输出太长：占 34% 上下文");
    expect(text).toContain("这段时间没有请求");
    expect(source.access).toContain("harness_stats");
  });

  it("metrics: waits while the statistics are still syncing, then notes it if they never finish", async () => {
    const queryHarnessStats = vi.fn(async () => ({ sync: { phase: "syncing" as const, completedSessions: 3, totalSessions: 10 }, data: { kind: "overview" as const, value: { current: null, previous: null, previousMetrics: null, metrics: null, flags: [] } } }));
    const sleep = vi.fn(async () => undefined);
    const text = await metricsSource({ stats: () => ({ queryHarnessStats } as never), sleep, syncWaitMs: 0 }).overview(await context());
    expect(text).toContain("还在后台补数据（3/10");
    expect(sleep).not.toHaveBeenCalled();
  });

  it("metrics: the wait for the statistics is one budget for both ranges", async () => {
    const queryHarnessStats = vi.fn(async () => ({ sync: { phase: "syncing" as const, completedSessions: 0, totalSessions: 1 }, data: { kind: "overview" as const, value: { current: null, previous: null, previousMetrics: null, metrics: null, flags: [] } } }));
    let clock = 0;
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
    const sleep = vi.fn(async (ms: number) => { clock += ms; });
    try { await metricsSource({ stats: () => ({ queryHarnessStats } as never), sleep, syncWaitMs: 3000 }).overview(await context()); } finally { now.mockRestore(); }
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it("history: counts, recent entries with the user's reasons, and the edits still open (expired ones included)", async () => {
    const source = historySource({ edits: async () => ({
      evolutionHistory: async () => [
        { id: "1", title: "缩短 bash 输出", at: "2026-12-01T10:00:00.000Z", result: "rejected" as const, source: { kind: "harness-engineer" as const, userReason: "太激进" } },
        { kinds: ["context"], rationale: "失败太多", evaluation: "未评估：主动修改", id: "2", title: "加重试", at: "2026-11-30T10:00:00.000Z", result: "applied" as const, source: { kind: "user" as const } },
        { id: "3", title: "换工具", at: "2026-11-29T10:00:00.000Z", result: "abandoned" as const, source: { kind: "harness-engineer" as const, abandonedBecause: "evaluation-worse" as const } },
      ],
      evolutionEdits: async () => [{ id: "old-edit", title: "旧修改", status: "expired" as const, statusNote: "main 变了，有冲突" }],
    }) });
    const text = await source.overview(await context());
    expect(text).toContain("历史共 3 条（已生效 1，已拒绝 1，已放弃 1）");
    expect(text).toContain("已拒绝：缩短 bash 输出（Harness 工程师提出；用户的理由：太激进）");
    expect(text).toContain("评估变差，自己放弃了");
    expect(text).toContain("种类：上下文；依据：失败太多；评估：未评估：主动修改");
    expect(text).toContain("old-edit（已过期）：旧修改，main 变了，有冲突");
    expect(text).toContain("harness_inspect");
  });

  it("history: no edit flow is an error", async () => {
    await expect(historySource({ edits: async () => undefined }).overview(await context())).rejects.toThrow("修改流程");
  });

  it("registry: lists registered sources, replaces by id, unregisters, and rejects bad ids", () => {
    const registry = new InputSourceRegistry();
    const a = { id: "a", name: "A", description: "", access: "", overview: async () => "" };
    const stop = registry.register(a);
    registry.register({ ...a, name: "A2" });
    expect(registry.list().map((source) => source.name)).toEqual(["A2"]);
    stop();
    expect(registry.list()).toHaveLength(1);
    expect(() => registry.register({ ...a, id: "Bad Id" })).toThrow("不合法");
  });
});

it("reads the target Agent's context and describes an unloaded Harness without substituting the base", async () => {
  const base = new ContextTextRegistry();
  const agent = new ContextTextRegistry();
  agent.register({ id: "system/private", text: "private", variables: [], resident: true, owner: { kind: "builtin", pluginId: "test" } });
  const rule = { id: "system/rules/global/fixture", text: "original rule", variables: [], resident: true, owner: { kind: "user-file" as const, path: "/fixture/AGENTS.md", exists: true } };
  const withdrawRule = agent.register(rule);
  agent.registerBundles([{ name: "private", order: 0, files: [
    { entryId: "system/private", path: "context/system/private.md", mode: "append", text: "guidance" },
    { entryId: rule.id, path: "context/system/rules/global/fixture.md", mode: "replace", base: agent.entry(rule.id)!.defaultDigest, text: "approved replacement" },
  ] }]);
  withdrawRule(); agent.register({ ...rule, text: "user changed the source rule" });
  const texts = vi.fn((agentId?: string) => agentId === "agt_y" ? agent : agentId === "unloaded" ? undefined : base);
  const source = contextSource({ texts });
  const overview = await source.overview({ ...await context(), agentId: "agt_y" });
  expect(overview).toContain("追加 private");
  expect(overview).toContain("基于旧内容的覆盖已停用");
  expect(texts).toHaveBeenLastCalledWith("agt_y");
  expect(await source.overview({ ...await context(), agentId: "unloaded" })).toContain("Harness 尚未加载");
  expect(await source.overview(await context())).not.toContain("追加 private");
});

for (const state of ["modified", "warning", "default"] as const) it(`context source: ${state}`, async () => {
  const entry = { id: "tool/read_file/description", owner: { kind: "builtin" as const, pluginId: "read" }, resident: true, defaultLength: 12, residentDelta: 4, appendedBy: state === "modified" ? ["checks"] : [], warnings: [] };
  const snapshot = { version: 1, entries: [entry], bundles: state === "default" ? [] : [{ name: "checks", order: 0, files: [] }], resident: { used: 123, limit: 8000 }, warnings: state === "warning" ? [{ code: "stale-base" as const, entryId: entry.id, bundle: "checks", message: "基于旧版默认文本" }] : [] };
  const source = contextSource({ texts: () => ({ snapshot: () => snapshot }) as never });
  const text = await source.overview(await context());
  expect(text).toContain("123 / 8000");
  if (state === "modified") expect(text).toContain("追加 checks");
  if (state === "warning") expect(text).toContain("基于旧版默认文本");
  if (state === "default") expect(text).toContain("当前使用默认文本");
});

it("context source describes reductions and includes added Skills among modified entries", async () => {
  const texts = new ContextTextRegistry();
  texts.register({ id: "system/test", text: "original default", variables: [], resident: true, owner: { kind: "builtin", pluginId: "test" } });
  texts.registerBundles([{ name: "checks", order: 0, files: [{ entryId: "system/test", path: "context/system/test.md", mode: "replace", text: "", base: "000000000000" }], skills: [{ entryId: "skills/new", path: "context/skills/new/SKILL.md", text: "body", description: "new" }] }]);
  const text = await contextSource({ texts: () => texts }).overview(await context());
  expect(text).toContain("包让常驻文本净减少 13 字符；上限 8000 字符");
  expect(text).toContain("改过的文本条目：2");
  expect(text).toContain("skills/new：新增 checks；常驻长度变化 3 字符");
  expect(text).toContain("常驻文本净减少 16 字符");
});

describe("input sources per Agent", () => {
  const owned = (sessionId: string, ownerAgentId?: string, extra: Record<string, unknown> = {}) => ({ sessionId, updatedAt: "2026-12-02T00:00:00Z", ...(ownerAgentId ? { ownerAgentId } : {}), ...extra }) as never;
  const all = [
    owned("plain"), owned("x1", "agt_x"), owned("x2", "agt_x"), owned("y1", "agt_y"),
    owned("coordinator", undefined, { space: { spaceId: "s", role: "coordinator" } }),
    owned("worker", "agt_x", { space: { spaceId: "s", role: "worker" } }),
    owned("engineer", undefined, { harnessEngineer: { runId: "r" } }),
  ];
  const ids = (list: readonly { sessionId: string }[]) => list.map(item => item.sessionId);

  it("the base group is the ordinary Sessions; an Agent's group is the Sessions it owns; the engineer's own and coordinators are never in either", () => {
    expect(ids(sessionsOfTarget(all, undefined))).toEqual(["plain"]);
    expect(ids(sessionsOfTarget(all, "agt_x"))).toEqual(["x1", "x2", "worker"]);
    expect(ids(sessionsOfTarget(all, "agt_y"))).toEqual(["y1"]);
    expect(ids(sessionsOfTarget(all, "agt_none"))).toEqual([]);
  });

  it("never looks at the Sessions of the external engine Agents", () => {
    const withEngines = [...all, owned("cc", "agt_claude-code"), owned("cx", "agt_codex")];
    expect(ids(sessionsOfTarget(withEngines, "agt_claude-code"))).toEqual([]);
    expect(ids(sessionsOfTarget(withEngines, "agt_codex"))).toEqual([]);
    expect(ids(sessionsOfTarget(withEngines, undefined))).toEqual(["plain"]);
  });

  it("sessions: the inventory of one Agent counts its own Sessions and says whose they are", async () => {
    const written: unknown[][] = [];
    const source = sessionsSource({ transcripts: () => ({ backfill: async () => [], writeInventory: async (...args) => { written.push(args); } }), listSessions: async () => all });
    const base = { ...(await context()), agentId: undefined };
    expect(await source.overview(base)).toContain("会话数：1");
    const text = await source.overview({ ...(await context()), agentId: "agt_x" });
    expect(text).toContain("会话数：3");
    expect(text).toContain("Agent agt_x 名下");
    expect(ids(written.at(-1)![1] as never)).toEqual(["x1", "x2", "worker"]);
  });

  it("metrics: an Agent's overview asks for that Agent's numbers only, the base asks for the base's", async () => {
    const queryHarnessStats = vi.fn(async () => ({ sync: { phase: "idle" as const, completedSessions: 1, totalSessions: 1 }, data: { kind: "overview" as const, value: { current: null, previous: null, previousMetrics: null, metrics: null, flags: [] } } }));
    const source = metricsSource({ stats: () => ({ queryHarnessStats } as never) });
    await source.overview({ ...(await context()), agentId: "agt_x" });
    expect(queryHarnessStats.mock.calls.map((call) => (call[0] as { filter: { agentId: string } }).filter.agentId)).toEqual(["agt_x", "agt_x"]);
  });

  it("history: an Agent reads its own history and open edits; the base reads everything", async () => {
    const filters: unknown[] = [];
    const source = historySource({ edits: async () => ({ evolutionHistory: async (filter?: unknown) => { filters.push(filter); return []; }, evolutionEdits: async (filter?: unknown) => { filters.push(filter); return []; } }) });
    await source.overview(await context());
    await source.overview({ ...(await context()), agentId: "agt_x" });
    expect(filters).toEqual([undefined, undefined, { agentId: "agt_x" }, { agentId: "agt_x" }]);
  });
});
