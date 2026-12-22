import { resolveText } from "./texts.js";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { SessionSurfaceEntry } from "@actspace/session-journal";
import { completeAuxiliaryText, type AuxiliaryRequestRecorder, type LlmServiceContract } from "@actspace/llm-service";

export type CompactionSummary = { readonly content: string; readonly pathlist?: readonly string[]; readonly metadata?: RuntimeJsonValue };

export interface CompactionSummarizer {
  summarize(entries: readonly SessionSurfaceEntry[], context: { readonly sessionId: string; readonly turnId?: string; readonly summaryIds?: readonly string[]; readonly signal?: AbortSignal }): Promise<CompactionSummary>;
}

export class DeterministicCompactionSummarizer implements CompactionSummarizer {
  async summarize(entries: readonly SessionSurfaceEntry[]): Promise<CompactionSummary> {
    const lines = entries.map((entry) => `${entry.node.kind}: ${summaryText(entry.node.content)}`);
    return { content: `Compacted history:\n${lines.join("\n")}` };
  }
}

export class LlmCompactionSummarizer implements CompactionSummarizer {
  constructor(private readonly options: { readonly llm: LlmServiceContract; readonly recorder: AuxiliaryRequestRecorder; readonly routeId: string | (() => string); readonly model: string; readonly getText?: import("@actspace/shared").ContextTextGetter }) {}

  async summarize(entries: readonly SessionSurfaceEntry[], context: { readonly sessionId: string; readonly turnId?: string; readonly summaryIds?: readonly string[]; readonly signal?: AbortSignal }): Promise<CompactionSummary> {
    const prior = entries.filter(entry => context.summaryIds?.includes(entry.node.messageId));
    const conversation = entries.filter(entry => !context.summaryIds?.includes(entry.node.messageId));
    const prepared = await this.options.llm.prepareAsync({
      routeId: typeof this.options.routeId === "function" ? this.options.routeId() : this.options.routeId,
      model: this.options.model,
      messages: [
        { role: "system", content: resolveText("prompt/compaction/system", {}, this.options.getText) },
        { role: "user", content: `${prior.length ? `<prior-summary>\n${prior.map(entry => summaryText(entry.node.content)).join("\n")}\n</prior-summary>\n` : ""}<conversation>\n${conversation.map(entry => `${entry.node.kind}: ${summaryText(entry.node.content)}`).join("\n")}\n</conversation>\n${resolveText("prompt/compaction/template", {}, this.options.getText)}${prior.length ? `\n${resolveText("prompt/compaction/prior-summary-rules", {}, this.options.getText)}` : ""}` },
      ],
      tools: [],
      sessionId: context.sessionId,
      signal: context.signal ?? new AbortController().signal,
    });
    const { text } = await completeAuxiliaryText(prepared, {
      recorder: this.options.recorder,
      owner: { sessionId: context.sessionId, purpose: "compaction", ...(context.turnId === undefined ? {} : { turnId: context.turnId }) },
      ...(context.signal ? { signal: context.signal } : {}),
    });
    if (!text.trim()) throw new Error("Compaction LLM returned no terminal summary.");
    return { content: text.trim(), metadata: { attemptId: prepared.request.requestId, routeId: prepared.request.routeId, model: prepared.request.model, registrationId: prepared.registration.registrationId, adapterVersion: prepared.registration.adapter.adapterVersion } };
  }
}

function summaryText(value: RuntimeJsonValue): string {
  const sanitized = stripRuntimeContext(value);
  return typeof sanitized === "string" ? sanitized : JSON.stringify(sanitized) ?? "";
}

function stripRuntimeContext(value: RuntimeJsonValue): RuntimeJsonValue {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.flatMap((item) => omitFromSummary(item) ? [] : [stripRuntimeContext(item)]);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, stripRuntimeContext(child)]));
}

function omitFromSummary(value: RuntimeJsonValue): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Readonly<Record<string, RuntimeJsonValue>>;
  // Opt-in image results already have a bounded action summary and recall instructions.
  return record.type === "runtime-context" || (record.type === "artifact" && record.imageHistory !== undefined);
}
