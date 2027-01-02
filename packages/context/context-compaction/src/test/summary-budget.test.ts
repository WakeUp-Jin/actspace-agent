import { expect, it, vi } from "vitest";
import { EMPTY_LLM_USAGE, LlmRouteRegistry, LlmService, type LlmAdapterDispatchInput, type LlmFailureKind } from "@actspace/llm-service";
import type { SessionSurfaceEntry } from "@actspace/session-journal";
import { CompactionPlugin, DEFAULT_COMPACTION_POLICY, LlmCompactionSummarizer } from "../index.js";
import { compactionSession } from "./session-fixture.js";

function fixture(window: number, respond: (index: number) => LlmFailureKind | undefined = () => undefined, stopReason = "stop", maxOutputTokens?: number) {
  const calls: { user: string; system: string; output?: number }[] = [];
  const routes = new LlmRouteRegistry();
  const dispatch = async ({ request }: LlmAdapterDispatchInput) => (async function* () {
      calls.push({ user: String(request.messages[1].content), system: String(request.messages[0].content), output: request.options.maxTokens });
      const kind = respond(calls.length);
      if (kind) yield { type: "error" as const, failure: { kind, message: "fixture failure", attempt: 1, retryable: false } };
      else yield { type: "done" as const, usage: EMPTY_LLM_USAGE, stopReason, content: [{ type: "text" as const, text: `carry-${calls.length}` }] };
    })();
  routes.register({ routeId: "utility", providerId: "test", modelPattern: "*", credentialRef: "test", defaults: {}, adapter: {
    adapterVersion: "test", dispatch,
    prepare: ({ request }) => ({ request: { ...request, contextWindow: window, maxOutputTokens }, dispatch }),
  } });
  const finish = vi.fn(async () => {});
  const summarizer = new LlmCompactionSummarizer({ llm: new LlmService(routes, { resolve: async () => ({}) }), routeId: "utility", model: "fixture", recorder: { start: async () => ({ finish }) } });
  return { summarizer, calls, finish };
}

const context = { sessionId: "s", summaryIds: ["prior"] };
function user(content: string): SessionSurfaceEntry { return { node: { kind: "user", messageId: "u", content }, sourceEventSeqs: [2] }; }

it("excludes both copies of 88 opaque replay payloads and prior metadata only from the summary", async () => {
  const { calls, summarizer } = fixture(1_048_576);
  const signature = "opaque".repeat(1500);
  const content = Array.from({ length: 88 }, () => ({ type: "reasoning", text: "", signature, replay: { payload: { thinkingSignature: signature } } }));
  await summarizer.summarize([
    { node: { kind: "user", messageId: "prior", content: { text: "keep constraints", metadata: { attemptId: "internal" } } }, sourceEventSeqs: [1] },
    { node: { kind: "assistant", messageId: "a", content: [...content, { type: "text", text: "verified" }] }, sourceEventSeqs: [2] },
  ], context);
  expect(calls).toHaveLength(1);
  expect(calls[0].user).not.toMatch(/opaque|internal|signature|replay/);
  expect(calls[0].user).toContain("keep constraints");
  expect(calls[0].user).toContain("verified");
  expect(content[0].signature).toBe(signature);
});

it("packs complete batches, carries prior summaries and partitions oversized Unicode tool results without loss", async () => {
  const { calls, summarizer, finish } = fixture(16_384);
  const result = await summarizer.summarize([
    { node: { kind: "user", messageId: "prior", content: "old task" }, sourceEventSeqs: [1] },
    user("goal"),
    { node: { kind: "assistant", messageId: "a", content: "call-1" }, sourceEventSeqs: [3] },
    { node: { kind: "tool-result", messageId: "r", callId: "1", isError: false, content: "result-1" }, sourceEventSeqs: [4] },
    { node: { kind: "assistant", messageId: "b", content: "call-2" }, sourceEventSeqs: [5] },
    { node: { kind: "tool-result", messageId: "t", callId: "2", isError: false, content: "🧩".repeat(24_000) }, sourceEventSeqs: [6] },
  ], context);
  expect(calls.length).toBeGreaterThan(1);
  expect(calls[0].user).toContain("old task");
  expect(calls.some(c => c.user.includes("call-1") && c.user.includes("result-1"))).toBe(true);
  for (const [i, c] of calls.entries()) {
    expect(c.output).toBeGreaterThan(0);
    expect((Buffer.byteLength(c.system + c.user) / 2) + c.output!).toBeLessThan(16_384);
    if (i) expect(c.user).toContain(`carry-${i}`);
    expect(c.user).not.toMatch(/[\uD800-\uDFFF]/u);
  }
  expect(calls.map(c => c.user).join("").match(/🧩/gu)).toHaveLength(24_000);
  expect(result.content).toBe(`carry-${calls.length}`);
  expect(finish).toHaveBeenCalledTimes(calls.length);
});

it("shrinks just the rejected prefix and caps repeated overflow attempts", async () => {
  const { calls, summarizer } = fixture(64_000, i => i === 1 ? "context-overflow" : undefined);
  await summarizer.summarize([user("π".repeat(30_000))], context);
  expect(calls[1].user.length).toBeLessThan(calls[0].user.length);
  expect(calls.slice(1).map(c => c.user).join("").match(/π/g)).toHaveLength(30_000);
  const always = fixture(64_000, () => "context-overflow");
  await expect(always.summarizer.summarize([user("z".repeat(100_000))], context)).rejects.toThrow();
  expect(always.calls.length).toBeGreaterThan(1);
  expect(always.calls.length).toBeLessThanOrEqual(5);
});

it("keeps the original surface after a later chunk fails, then commits once on manual retry", async () => {
  const session = await compactionSession();
  try {
    for (const [i, content] of ["z".repeat(100_000), "latest"].entries()) await session.append({ type: "user/message", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { messageId: `tail-${i}`, content }, surface: { kind: "append" } });
    const before = session.journal.surface;
    const { summarizer } = fixture(16_384, i => i === 2 ? "network" : undefined);
    const plugin = new CompactionPlugin(DEFAULT_COMPACTION_POLICY, summarizer);
    await expect(plugin.compact(session)).rejects.toThrow("fixture failure");
    expect(session.journal.surface).toEqual(before);
    expect(await plugin.compact(session)).toBe(true);
    expect(session.journal.surface.replaceGeneration).toBe(before.replaceGeneration + 1);
    expect(session.journal.surface.entries.at(-1)?.node.content).toBe("latest");
  } finally { await session.close(); }
});

it("does not dispatch past cancellation or when the template alone is over budget", async () => {
  const controller = new AbortController();
  const aborted = fixture(16_384, () => { controller.abort(); return undefined; });
  await expect(aborted.summarizer.summarize([user("q".repeat(100_000))], { ...context, signal: controller.signal })).rejects.toThrow();
  expect(aborted.calls).toHaveLength(1);
  const tiny = fixture(128);
  await expect(tiny.summarizer.summarize([user("x")], context)).rejects.toThrow();
  expect(tiny.calls).toHaveLength(0);
});

it("never commits a truncated pi-ai response", async () => {
  const { summarizer } = fixture(65_536, undefined, "max-tokens");
  await expect(summarizer.summarize([user("goal")], context)).rejects.toThrow(/complete/);
});

it("packs a multi-million-character single message and an oversized old summary without dropping either", async () => {
  const { summarizer, calls } = fixture(1_048_576);
  await summarizer.summarize([{ node: { kind: "user", messageId: "prior", content: "Ω".repeat(1_000_000) }, sourceEventSeqs: [1] }, user("#".repeat(4_500_000))], context);
  expect(calls.length).toBeGreaterThan(2);
  expect(calls.length).toBeLessThan(10);
  expect(calls.reduce((sum, c) => sum + (c.user.match(/Ω+/g) ?? []).reduce((n, run) => n + run.length, 0), 0)).toBe(1_000_000);
  expect(calls.reduce((sum, c) => sum + (c.user.match(/#{20,}/g) ?? []).reduce((n, run) => n + run.length, 0), 0)).toBe(4_500_000);
});

it("respects the selected utility model output cap even for a large input window", async () => {
  const { summarizer, calls } = fixture(1_048_576, undefined, "stop", 2_048);
  await summarizer.summarize([user("task")], context);
  expect(calls[0].output).toBe(2_048);
});
