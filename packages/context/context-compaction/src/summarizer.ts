import { resolveText } from "./texts.js";
import { summaryGroups, summaryText, takePrefix } from "./summary-input.js";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { SessionSurfaceEntry } from "@actspace/session-journal";
import { completeAuxiliaryText, isLlmRuntimeError, type AuxiliaryRequestRecorder, type LlmServiceContract } from "@actspace/llm-service";

export type CompactionSummary = { readonly content: string; readonly pathlist?: readonly string[]; readonly metadata?: RuntimeJsonValue };
type SummaryContext = { readonly sessionId: string; readonly turnId?: string; readonly summaryIds?: readonly string[]; readonly signal?: AbortSignal };

export interface CompactionSummarizer {
  summarize(entries: readonly SessionSurfaceEntry[], context: SummaryContext): Promise<CompactionSummary>;
}

export class DeterministicCompactionSummarizer implements CompactionSummarizer {
  async summarize(entries: readonly SessionSurfaceEntry[]): Promise<CompactionSummary> {
    const lines = entries.map((entry) => `${entry.node.kind}: ${summaryText(entry.node.content)}`);
    return { content: `Compacted history:\n${lines.join("\n")}` };
  }
}

const UNKNOWN_WINDOW = 65_536;
const MAX_CALLS = 32;
const MAX_REDUCTIONS = 4;

export class LlmCompactionSummarizer implements CompactionSummarizer {
  constructor(private readonly options: { readonly llm: LlmServiceContract; readonly recorder: AuxiliaryRequestRecorder; readonly routeId: string | (() => string); readonly model: string; readonly getText?: import("@actspace/shared").ContextTextGetter }) {}

  async summarize(entries: readonly SessionSurfaceEntry[], context: SummaryContext): Promise<CompactionSummary> {
    const signal = context.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    const groups = summaryGroups(entries, context.summaryIds);
    const routeId = typeof this.options.routeId === "function" ? this.options.routeId() : this.options.routeId;
    const system = resolveText("prompt/compaction/system", {}, this.options.getText);
    const template = resolveText("prompt/compaction/template", {}, this.options.getText);
    const rules = resolveText("prompt/compaction/prior-summary-rules", {}, this.options.getText);
    const render = (prior: string, conversation: string) => `${prior ? `<prior-summary>\n${prior}\n</prior-summary>\n` : ""}<conversation>\n${conversation}\n</conversation>\n${template}${prior ? `\n${rules}` : ""}`;
    let cursor = { index: 0, offset: 0 };
    let carry = "";
    let window: number | undefined;
    let outputLimit = 16_384;
    let target: string | undefined;
    let limit = Infinity;
    let reductions = 0;
    let calls = 0;
    // No partial summary is published. Only advance once the provider returned a complete summary.
    while (calls < MAX_CALLS) {
      signal.throwIfAborted();
      const capacity = window ?? UNKNOWN_WINDOW;
      const maxTokens = Math.min(outputLimit, Math.floor(capacity / 8));
      const safety = Math.max(256, Math.ceil(capacity / 10));
      // Include both message wrappers and reserve room for merging the previous summary.
      const overhead = Buffer.byteLength(system) + Buffer.byteLength(render(carry || " ", "")) + 2;
      const budget = Math.min(limit, (capacity - maxTokens - safety) * 2 - overhead);
      if (budget < 4) throw new Error("Compaction model has insufficient space for the summary prompt and output.");
      const chunk = takePrefix(groups, cursor, budget);
      const prior = [carry, chunk.prior].filter(Boolean).join("\n");
      const user = render(prior, chunk.conversation);
      const prepared = await this.options.llm.prepareAsync({
        routeId, model: this.options.model, sessionId: context.sessionId, signal,
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
        tools: [], options: { maxTokens },
      });
      // Only prepare resolves the utility model. Discard the provisional call without
      // dispatching or accounting it and repack for the actual window when necessary.
      const resolved = prepared.request.contextWindow;
      const actual = resolved && Number.isFinite(resolved) && resolved > 0 ? resolved : UNKNOWN_WINDOW;
      const ceiling = prepared.request.maxOutputTokens;
      const identity = JSON.stringify([prepared.registration.registrationId, prepared.request.model, prepared.request.modelIdentity]);
      if (target !== undefined && identity !== target) {
        prepared.release();
        throw new Error("Compaction model changed during summarization.");
      }
      target = identity;
      if (ceiling && ceiling > 0) outputLimit = Math.min(outputLimit, ceiling);
      if (actual !== capacity || outputLimit < maxTokens) {
        prepared.release();
        if (window !== undefined) throw new Error("Compaction model capacity changed during summarization.");
        window = actual;
        continue;
      }
      window = actual;
      if (signal.aborted) { prepared.release(); signal.throwIfAborted(); }
      calls++;
      try {
        const { text, stopReason } = await completeAuxiliaryText(prepared, {
          recorder: this.options.recorder,
          owner: { sessionId: context.sessionId, purpose: "compaction", ...(context.turnId === undefined ? {} : { turnId: context.turnId }) },
          signal,
        });
        signal.throwIfAborted();
        if (!text.trim() || stopReason === "length" || stopReason === "max-tokens") throw new Error("Compaction LLM returned no complete terminal summary.");
        carry = text.trim();
        cursor = chunk.next;
        if (cursor.index === groups.length) {
          return { content: carry, metadata: { attemptId: prepared.request.requestId, routeId: prepared.request.routeId, model: prepared.request.model, registrationId: prepared.registration.registrationId, adapterVersion: prepared.registration.adapter.adapterVersion } };
        }
      } catch (error) {
        signal.throwIfAborted();
        if (!isLlmRuntimeError(error) || error.failure.kind !== "context-overflow" || reductions >= MAX_REDUCTIONS || chunk.used < 8) throw error;
        reductions++;
        limit = Math.floor(chunk.used / 2);
      }
    }
    throw new Error("Compaction reached the summary request limit. Choose a larger context window and retry.");
  }
}
