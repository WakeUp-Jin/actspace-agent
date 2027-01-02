// @vitest-environment node
import { beforeAll, expect, it, vi } from "vitest";
import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import { usageActivityCost, type UsageActivitySnapshot } from "@actspace/shared";

it("rejects negative, ambiguous zero and missing currency without losing verified zero or historical money", () => {
  const costProvenance = { version: 1, basis: "provider-reported", pricingSnapshot: null, reason: null };
  expect(usageActivityCost({ cost: -1, costCurrency: "USD", costProvenance }).costAmount).toBeNull();
  expect(usageActivityCost({ cost: 0, costCurrency: "USD" }).costAmount).toBeNull();
  expect(usageActivityCost({ cost: 1, costProvenance }).costAmount).toBeNull();
  expect(usageActivityCost({ cost: 0, costCurrency: "USD", costProvenance }).costAmount).toBe(0);
  expect(usageActivityCost({ cost: 7.2, costCurrency: "CNY" })).toMatchObject({ costAmount: 1, historicalUnverified: true });
});

// worker 脚本在导入时读取 workerData 并向 parentPort 注册监听；这里替换成可直接驱动的假实现。
const port = vi.hoisted(() => ({ listener: undefined as undefined | ((message: unknown) => void), replies: new Map<string, (value: { ok: boolean; result?: unknown; error?: string }) => void>(), seq: 0 }));
vi.mock("node:worker_threads", () => ({
  workerData: { dataRoot: "/nonexistent-usage-read-model-test" },
  parentPort: {
    on: (_name: string, listener: (message: unknown) => void) => { port.listener = listener; },
    postMessage: (message: { id: string; ok?: boolean; result?: unknown; error?: string }) => { if (message.ok !== undefined) port.replies.get(message.id)?.({ ok: message.ok, result: message.result, error: message.error }); },
  },
}));

const TIME = "2026-08-23T00:00:00.000Z";
function event(seq: number, type: string, data: unknown): SessionEventEnvelopeV1 {
  return { recordKind: "event", seq, type, eventVersion: 1, criticality: "required", time: TIME, source: { ownerPluginId: "@actspace/core" }, data, surface: null, provenance: { sourceEventSeqs: [], contributorIds: [] } } as unknown as SessionEventEnvelopeV1;
}
function send<T>(message: Record<string, unknown>): Promise<T> {
  const id = `m${port.seq++}`;
  return new Promise((resolve, reject) => {
    port.replies.set(id, (reply) => reply.ok ? resolve(reply.result as T) : reject(new Error(reply.error)));
    port.listener!({ id, ...message });
  });
}

beforeAll(async () => { await import("../usage-read-model-worker.js"); });

it("estimates historical Astra requests once, with the same USD and provenance in detail and rollups", async () => {
  const journal: SessionEventEnvelopeV1[] = [];
  const emit = (type: string, data: unknown) => journal.push(event(journal.length, type, data));
  const usage = { inputTokens: 3_000, outputTokens: 804, cacheReadTokens: 660_000, reasoningTokens: 600, cost: null,
    costProvenance: { version: 1, basis: "unknown", reason: "model-price-unavailable", pricingSnapshot: null } };
  for (const id of ["a", "b", "free", "reported", "running"]) {
    const header = { requestId: id, turnId: "t", stepId: id, model: "gpt-6.3-astra", routeId: "default" };
    emit("request/header", header);
    if (id === "running") continue;
    const report = id === "reported" || id === "free";
    const measured = report ? { ...usage, costCurrency: "USD", cost: id === "free" ? 0 : 0.003, costProvenance: { ...usage.costProvenance, basis: "provider-reported", reason: null } }
      : { ...usage, outputTokens: id === "a" ? 804 : 692 };
    emit("assistant/message", { requestId: id, finishReason: "stop", usage: measured });
    emit("step/end", { stepId: id, reason: "completed", usage: measured });
  }
  await send({ type: "fallback-begin" });
  await send({ type: "fallback-append", source: { sessionId: "fixture", title: "fixture", throughJournalSeq: journal.length - 1, workspaceRoot: null }, events: journal });
  const result = await send<UsageActivitySnapshot>({ type: "fallback-query", request: "activity", input: { scope: "global", range: "total", requestRowsPage: { page: 1 } } });
  const row = (id: string) => result.rows.find(r => r.requestId === id)!;
  expect(row("a")).toMatchObject({ tokens: { totalTokens: 663804 }, costBasis: "estimated", costProvenance: { basis: "estimated", pricingSnapshot: { apiModel: "gpt-6.3-astra", referenceModel: "gpt-6-astra" } } });
  expect(row("a").costAmount).toBeCloseTo(0.7302, 10);
  expect(row("b").tokens.totalTokens).toBe(663692);
  expect(row("b").costAmount).toBeCloseTo(0.7246, 10);
  expect(row("free")).toMatchObject({ costBasis: "priced", costAmount: 0 });
  expect(row("reported")).toMatchObject({ costBasis: "priced", costAmount: 0.003 });
  expect(row("running")).toMatchObject({ status: "running", costAmount: null });
  expect(result.summary.requestCount).toBe(5);
  expect(result.summary.costUsd).toBeCloseTo(1.4578, 10);
  for (const summary of [result.costSummary!, result.aggregates!.models[0].costSummary, result.aggregates!.providers[0].costSummary]) {
    expect(summary).toMatchObject({ knownCostRequestCount: 4, estimatedRequestCount: 2, unknownCostRequestCount: 0 });
    expect(summary.costUsd).toBeCloseTo(1.4578, 10);
  }
});

it("respects frozen rates, per-connection multipliers and unknown or free buckets on the bulk path", async () => {
  const events: SessionEventEnvelopeV1[] = [];
  const add = (id: string, model: string, pricingMultiplier: number, snapshot: unknown = null, outputTokens: number | null = 200) => {
    const modelIdentity = { connectionId: id, providerId: id, modelKey: `openrouter:connection/${id}/${model}`, pricingMultiplier };
    const data = { logicalRequestId: id, attemptId: id, purpose: "session-title", modelIdentity, model };
    const usage = { inputTokens: 100, outputTokens, cacheReadTokens: 300, cacheWriteTokens: 100, cacheWrite1hTokens: 40,
      costProvenance: { version: 1, basis: "unknown", reason: snapshot ? "unsupported-billing-rule" : "model-price-unavailable", pricingSnapshot: snapshot } };
    events.push(event(events.length, "llm/auxiliary-start", data), event(events.length + 1, "llm/auxiliary-end", { ...data, status: "success", usage }));
  };
  const snapshot = { apiModel: "shared", currency: "USD", multiplier: 0.5, rates: { input: 2, output: 4, cacheRead: null, cacheWrite: 3 }, unsupportedBilling: true };
  add("saved", "shared", 0.5, snapshot);
  add("free", "shared", 1, { ...snapshot, rates: { ...snapshot.rates, input: 0, output: 0, cacheWrite: 0 } });
  add("catalog", "openai/gpt-6.3-astra:nitro", 0.5);
  add("median", "opaque-llm", 1);
  add("half", "opaque-llm", 0.5);
  add("missing", "opaque-llm", 1, null, null);
  add("zero", "opaque-llm", 0);
  add("exact", "gpt-6-sol", 1);
  add("cny", "shared", 1, { ...snapshot, currency: "CNY" });
  await send({ type: "fallback-begin" });
  await send({ type: "fallback-append", source: { sessionId: "fixture", title: "fixture", throughJournalSeq: events.length - 1, workspaceRoot: null }, events });
  const result = await send<UsageActivitySnapshot>({ type: "fallback-query", request: "activity", input: { scope: "global", range: "total", requestRowsPage: { page: 1 } } });
  const row = (id: string) => result.rows.find(r => r.connectionId === id)!;
  expect(row("saved").costAmount).toBeCloseTo((200 + 800 + 600 + 180 + 160) / 1e6, 12);
  expect(row("free").costAmount).toBe(0);
  expect(row("catalog").costAmount).toBeCloseTo((1000 + 10000 + 300 + 750 + 800) / 2e6, 12);
  expect(row("median").costProvenance?.pricingSnapshot?.strategy).toBe("catalog-median");
  expect(row("median").costAmount).toBeGreaterThan(0);
  expect(row("half").costAmount).toBeCloseTo(row("median").costAmount! / 2, 12);
  expect(row("zero").costAmount).toBe(0);
  expect(row("missing").costAmount).toBeNull();
  expect(row("exact").costProvenance?.pricingSnapshot?.rates.input).toBe(2);
  expect(row("cny").costAmount).toBeCloseTo(row("saved").costAmount! / 7.2, 12);
  expect(result.costSummary).toMatchObject({ estimatedRequestCount: 8, knownCostRequestCount: 8, unknownCostRequestCount: 1 });
  expect(result.auxiliary?.[0]).toMatchObject({ estimatedRequestCount: 8, knownCostRequestCount: 8 });
  expect(result.costSummary?.costUsd).toBeCloseTo(result.rows.reduce((sum, item) => sum + (item.costAmount ?? 0), 0), 12);
});

it("keeps running requests and token-less failures out of the unknown counts", async () => {
  const header = (n: number, requestId: string) => event(n, "request/header", { requestId, turnId: "t", stepId: `s-${requestId}`, model: "custom-model", routeId: "custom" });
  const priced = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cost: 1, costCurrency: "USD", source: "provider-reported" };
  const journal = [
    header(0, "running"), // 中断残留，永远停在 running
    header(1, "failed"), event(2, "assistant/message", { requestId: "failed", finishReason: "failed" }), // 失败且没有 token
    header(3, "unpriced"), event(4, "assistant/message", { requestId: "unpriced", finishReason: "stop", usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cost: null, costCurrency: null, costProvenance: { version: 1, basis: "unknown", reason: "model-price-unavailable", pricingSnapshot: null } } }), // 有 token 但没有定价
    header(5, "known"), event(6, "assistant/message", { requestId: "known", finishReason: "stop", usage: priced }),
  ];
  await send({ type: "fallback-begin" });
  await send({ type: "fallback-append", source: { sessionId: "s", title: "S", throughJournalSeq: 6, workspaceRoot: null }, events: journal });
  const result = await send<UsageActivitySnapshot>({ type: "fallback-query", request: "activity", input: { scope: "global", range: "total", requestRowsPage: { page: 1 } } });

  expect(result.summary.requestCount).toBe(4);
  expect(result.summary.runningCount).toBe(1);
  // 只有真正失败（无 usage）的那一次算缺少用量；running 不算。
  expect(result.summary.unknownTokenRequestCounts).toMatchObject({ input: 1, output: 1, total: 1 });
  expect(result.costSummary).toMatchObject({ knownCostRequestCount: 1, unknownCostRequestCount: 1 });
  expect(result.summary.costUnavailableCount).toBe(1);
  const model = result.aggregates!.models[0];
  expect(model.unknownTokenRequestCount).toBe(1);
  expect(model.costSummary.unknownCostRequestCount).toBe(1);
});
