import { EMPTY_LLM_USAGE } from "@actspace/llm-service";
import { expect, it, vi } from "vitest";
import type { LlmService } from "@actspace/llm-service";
import { DeterministicCompactionSummarizer, LlmCompactionSummarizer } from "../summarizer.js";
import { chooseCompactionRegion } from "../region.js";
import { DEFAULT_COMPACTION_POLICY } from "../policy.js";

it("summarizes opt-in image results by their bounded tool text alone and leaves ordinary attachments intact", async () => {
  const summary = await new DeterministicCompactionSummarizer().summarize([{
    node: { kind: "tool-result", messageId: "message", callId: "call", isError: false, content: [
      { type: "text", text: "click sent F1. Use list_frames and recall_frame" },
      { type: "artifact", artifact: { artifactId: "private-image", mediaType: "image/png" }, imageHistory: { sessionId: "owner" } },
      { type: "artifact", artifact: { artifactId: "ordinary", mediaType: "image/png" } },
    ] },
    sourceEventSeqs: [1],
  }]);
  expect(summary.content).toContain("click sent F1. Use list_frames and recall_frame");
  expect(summary.content).toContain("ordinary");
  expect(summary.content).not.toMatch(/private-image|imageHistory|owner/);
});

it("passes the full Relevant Files instruction, prior summary once, no tools, and cancellation", async () => {
  const release = vi.fn(); const signal = new AbortController().signal;
  const prepareAsync = vi.fn(async request => ({ request: { ...request, requestId: "fixture-request" }, registration: { registrationId: "test", adapter: { adapterVersion: "test" } }, release,
    dispatch: async () => (async function* () { yield { type: "done", usage: EMPTY_LLM_USAGE, stopReason: "stop", content: [{ type: "text", text: "summary\n## Relevant files / directories\nAGENTS.md" }] }; })() }));
  const summarizer = new LlmCompactionSummarizer({ recorder: { start: async () => ({ finish: async () => {} }) }, llm: { prepareAsync } as unknown as LlmService, routeId: "utility", model: "default" });
  const summary = await summarizer.summarize([
    { node: { kind: "user", messageId: "prior", content: "PRIOR-FACT" }, sourceEventSeqs: [1] },
    { node: { kind: "user", messageId: "new", content: "NEW-FACT" }, sourceEventSeqs: [2] },
  ], { sessionId: "s", summaryIds: ["prior"], signal });
  const request = prepareAsync.mock.calls[0][0];
  expect(request.tools).toEqual([]); expect(request.signal).toBe(signal);
  const text = JSON.stringify(request.messages);
  expect(text.match(/PRIOR-FACT/g)).toHaveLength(1); expect(text.match(/NEW-FACT/g)).toHaveLength(1);
  expect(text).toContain("## Relevant Files"); expect(text).toContain("<prior-summary>");
  expect(summary.content).toContain("AGENTS.md"); expect(release).toHaveBeenCalledOnce();
});

it("does not split an assistant call and its trailing tool results", () => {
  const entries = ["user", "user", "assistant", "tool-result", "tool-result"].map((kind, i) => ({ node: { kind, messageId: `m${i}`, content: "x" }, sourceEventSeqs: [i] }));
  expect(chooseCompactionRegion({ entries, replaceGeneration: 0 } as never, { ...DEFAULT_COMPACTION_POLICY, minimumRegionEntries: 2 })).toEqual({ start: 0, end: 2 });
});

it("protects the latest input or tool batch even in a short overflowing conversation", () => {
  const entries = ["user", "assistant", "tool-result", "user"].map((kind, i) => ({ node: { kind, messageId: String(i), content: "x" }, sourceEventSeqs: [i] }));
  expect(chooseCompactionRegion({ entries, replaceGeneration: 0 } as never, DEFAULT_COMPACTION_POLICY, true)).toEqual({ start: 0, end: 3 });
  expect(chooseCompactionRegion({ entries: entries.slice(0, 3), replaceGeneration: 0 } as never, DEFAULT_COMPACTION_POLICY, true)).toEqual({ start: 0, end: 1 });
  expect(chooseCompactionRegion({ entries: entries.slice(0, 1), replaceGeneration: 0 } as never, DEFAULT_COMPACTION_POLICY, true)).toBeNull();
});
