import { expect, it, vi } from "vitest";
import { ContextCompactionCoordinator } from "@actspace/context-engine";
import { EMPTY_LLM_USAGE, type LlmStreamEvent } from "@actspace/llm-service";
import { runToolStreamFixture } from "../testing.js";

function coordinator(auto = false) {
  const compaction = new ContextCompactionCoordinator();
  const summarize = vi.fn(async () => ({ content: "TASK-SUMMARY" }));
  compaction.register({ shouldCompact: () => auto,
    select: ctx => ctx.content.conversation.entries.length > 1 ? { start: 0, end: 1 } : null,
    summarize });
  return { compaction, summarize };
}
const overflow: LlmStreamEvent = { type: "error", failure: { kind: "context-overflow", message: "input too large", retryable: false, attempt: 1 } };
const done: LlmStreamEvent = { type: "done", usage: EMPTY_LLM_USAGE, stopReason: "stop", content: [{ type: "text", text: "ok" }] };

it("recovers an unobservable provider overflow once within a Step without replaying tool work", async () => {
  const { compaction, summarize } = coordinator();
  const execute = vi.fn(async () => ({ status: "completed" as const, summary: "done", modelOutput: [{ type: "text" as const, text: "result-once" }] }));
  const requests: string[] = [];
  const { journal, result } = await runToolStreamFixture({ compaction, execute,
    onMessages: m => requests.push(JSON.stringify(m)),
    stream: async function* () {
      if (requests.length === 1) yield { type: "done", usage: EMPTY_LLM_USAGE, stopReason: "tool-use", content: [{ type: "tool-call", callId: "one", name: "read_file", arguments: '{"path":"fixture"}' }] };
      else yield requests.length === 2 ? overflow : done;
    },
  });
  expect(result.reason).toBe("completed");
  expect(execute).toHaveBeenCalledOnce();
  expect(summarize).toHaveBeenCalledOnce();
  expect(requests).toHaveLength(3);
  expect(requests[2]).toContain("TASK-SUMMARY");
  expect(requests[2]).toContain("result-once");
  expect(journal.filter(e => e.type === "llm/retry")).toHaveLength(1);
  expect(journal.filter(e => e.type === "compaction/end")[0].data).toMatchObject({ trigger: "auto" });
});

it("recovers a known oversized input before any dispatch and keeps the new input", async () => {
  const { compaction, summarize } = coordinator();
  const requests: string[] = [];
  await runToolStreamFixture({ compaction, content: "new goal", terminalOnly: true, contextWindow: 5_000,
    seedSession: async session => { await session.append({ type: "user/message", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { messageId: "old", content: "a".repeat(30_000) }, surface: { kind: "append" } }); },
    onMessages: m => requests.push(JSON.stringify(m)),
  });
  expect(summarize).toHaveBeenCalledOnce();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toContain("new goal");
  expect(requests[0]).toContain("TASK-SUMMARY");
});

it("does not retry visible output or a second overflow", async () => {
  for (const visible of [true, false]) {
    const { compaction, summarize } = coordinator();
    let attempts = 0;
    await expect(runToolStreamFixture({ compaction, onLoop: async loop => { await loop.runTurn({ content: "seed" }); },
      stream: async function* () {
        if (++attempts === 1) { yield done; return; }
        if (visible) yield { type: "text-delta", text: "partial" };
        yield overflow;
      },
    })).rejects.toThrow("input too large");
    expect(attempts).toBe(visible ? 2 : 3);
    expect(summarize).toHaveBeenCalledTimes(visible ? 0 : 1);
  }
});

it("backs off failed automatic summaries and permits immediate manual recovery", async () => {
  const { compaction, summarize } = coordinator(true);
  let runManual: () => Promise<boolean>;
  summarize.mockRejectedValue(new Error("permanent"));
  await runToolStreamFixture({ compaction, terminalOnly: true, onLoop: async loop => {
    for (let i = 0; i < 12; i++) await loop.runTurn({ content: `step-${i}` });
    expect(summarize.mock.calls.length).toBeLessThan(6);
    summarize.mockResolvedValue({ content: "recovered" });
    expect(await runManual()).toBe(true);
  }, seedSession: async session => { runManual = () => compaction.compact(session); } });
  expect(summarize.mock.calls.length).toBeGreaterThan(0);
});

it.each([
  ["during summary", 42], ["after summary", 0], ["before replacement", 42],
  ["during summary", undefined], ["summary failure", 42], ["success", 42],
] as const)("settles reported overflow usage once on %s (input %s)", async (stage, tokens) => {
  const { compaction, summarize } = coordinator();
  let loop: import("../loop.js").AgentLoop;
  let attempts = 0;
  const usage = tokens === undefined ? undefined : { ...EMPTY_LLM_USAGE, inputTokens: tokens, outputTokens: 0, source: "provider-reported" as const };
  const execute = vi.fn(async () => ({ status: "completed" as const, summary: "done", modelOutput: [{ type: "text" as const, text: "kept" }] }));
  summarize.mockImplementation(async () => {
    if (stage === "summary failure") throw new Error("offline");
    if (stage === "during summary") { loop.abort(); throw new Error("cancelled"); }
    if (stage === "after summary") loop.abort();
    return { content: "summary" };
  });
  if (stage === "before replacement") compaction.registerDisclosure({
    recover: async () => false, prepare: async () => { loop.abort(); }, applied: async () => {},
  });
  let journal: Awaited<ReturnType<typeof runToolStreamFixture>>["journal"] = [];
  const running = runToolStreamFixture({ compaction, execute, onLoop: value => { loop = value; },
    onJournal: events => { journal = [...events]; },
    stream: async function* () {
      attempts++;
      if (attempts === 1) yield { type: "done", usage: EMPTY_LLM_USAGE, stopReason: "tool-use", content: [{ type: "tool-call", callId: "once", name: "read_file", arguments: '{"path":"fixture"}' }] };
      else if (attempts === 2) yield { ...overflow, ...(usage ? { usage } : {}) };
      else yield done;
    },
  });
  if (stage === "summary failure") await expect(running).rejects.toThrow("input too large");
  else expect((await running).result.reason).toBe(stage === "success" ? "completed" : "aborted");
  const rejected = journal.filter(e => e.type === "request/header")[1].data as { requestId: string };
  const settlements = journal.filter(e => (e.type === "llm/retry" || e.type === "assistant/message") && (e.data as { requestId: string }).requestId === rejected.requestId);
  expect(settlements).toHaveLength(1);
  const [settled] = settlements;
  expect(settled.type).toBe(stage === "success" ? "llm/retry" : "assistant/message");
  if (stage !== "success") expect(settled.data).toMatchObject({ finishReason: stage === "summary failure" ? "failed" : "aborted" });
  expect((settled.data as { usage?: unknown }).usage ?? {}).toEqual(usage ?? {});
  expect(settled.data).not.toHaveProperty("recovery");
  expect(journal.filter(e => e.type === "surface/replaced")).toHaveLength(stage === "success" ? 1 : 0);
  expect(journal.filter(e => e.type === "user/message")).toHaveLength(1);
  expect(attempts).toBe(stage === "success" ? 3 : 2);
  expect(execute).toHaveBeenCalledOnce();
});
