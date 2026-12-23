import type { SessionEventEnvelopeV1 } from "./event-envelope.js";

/** An opt-in policy on an image artifact block. The tool's result remains the only durable fact. */
export type ToolImageHistory = {
  readonly sessionId: string;
  readonly pluginId: string;
  readonly name: string;
  readonly kind: "capture" | "recall";
  readonly limit: number;
  readonly frameId: string;
  readonly capturedAt: string;
  readonly width: number;
  readonly height: number;
  readonly action: string;
  readonly delivery: "sent" | "not_sent";
};
export type ToolImageArtifact = {
  readonly artifactId: string;
  readonly mediaType: string;
  readonly size: number;
  readonly sha256: string;
};
export type ToolImageBlock = {
  readonly type: "artifact";
  readonly artifact: ToolImageArtifact;
  readonly imageHistory: ToolImageHistory;
  readonly label?: string;
};
export type ToolImageRecord = ToolImageHistory & {
  readonly callId: string;
  readonly artifact: ToolImageArtifact;
};
export interface ToolImageStream {
  readonly sessionId: string;
  readonly pluginId: string;
  readonly name: string;
  readonly limit: number;
  get(frameId: string): ToolImageRecord | undefined;
  /** Match a visible block to its original capture using this Journal's index and validators. */
  match(callId: string, block: unknown): { readonly block: ToolImageBlock; readonly original: ToolImageRecord } | undefined;
  /** Newest first, exclusive cursor. An unknown or rewound cursor fails closed. */
  page(limit: number, cursor?: string): { readonly records: readonly ToolImageRecord[]; readonly nextCursor?: string } | undefined;
  recallCall(stepId?: string): string | undefined;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function id(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}
function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
export function isToolImageBlock(value: unknown): value is ToolImageBlock {
  if (!record(value) || value.type !== "artifact") return false;
  const { imageHistory: tag, artifact } = value;
  return record(tag) && record(artifact)
    && typeof tag.sessionId === "string" && typeof tag.pluginId === "string" && typeof tag.name === "string"
    && (tag.kind === "capture" || tag.kind === "recall") && positive(tag.limit) && tag.limit <= 8
    && id(tag.frameId) && positive(tag.width) && positive(tag.height)
    && typeof tag.capturedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(tag.capturedAt)
    && Number.isFinite(Date.parse(tag.capturedAt))
    && id(tag.action) && (tag.delivery === "sent" || tag.delivery === "not_sent")
    && id(artifact.artifactId) && typeof artifact.mediaType === "string" && artifact.mediaType.startsWith("image/")
    && positive(artifact.size) && typeof artifact.sha256 === "string" && /^[a-f0-9]{64}$/.test(artifact.sha256);
}
export function sameToolImageArtifact(a: ToolImageArtifact, b: unknown): boolean {
  return record(b) && a.artifactId === b.artifactId && a.mediaType === b.mediaType && a.size === b.size && a.sha256 === b.sha256;
}

class Stream implements ToolImageStream {
  constructor(readonly sessionId: string, readonly pluginId: string, readonly name: string, readonly limit: number) {}

  readonly #records: ToolImageRecord[] = [];
  readonly #positions = new Map<string, number>();
  recall?: { readonly callId: string; readonly frameId: string; stepId?: string };

  get(frameId: string): ToolImageRecord | undefined {
    const position = this.#positions.get(frameId);
    return position === undefined ? undefined : this.#records[position];
  }

  match(callId: string, block: unknown) {
    if (!isToolImageBlock(block)) return;
    const tag = block.imageHistory;
    if (tag.sessionId !== this.sessionId || tag.pluginId !== this.pluginId || tag.name !== this.name || tag.limit !== this.limit) return;
    const original = this.get(tag.frameId);
    if (!original || !sameToolImageArtifact(original.artifact, block.artifact)) return;
    if (tag.kind === "capture") {
      if (original.callId !== callId) return;
    } else if (this.recall?.callId !== callId || this.recall.frameId !== tag.frameId) return;
    return { block, original };
  }

  capture(block: ToolImageBlock, callId: string): void {
    const tag = block.imageHistory;
    if (tag.limit !== this.limit || this.#positions.has(tag.frameId)) return;
    this.#positions.set(tag.frameId, this.#records.length);
    this.#records.push(Object.freeze({ ...tag, callId, artifact: block.artifact }));
  }

  page(limit: number, cursor?: string) {
    const end = cursor === undefined ? this.#records.length : this.#positions.get(cursor);
    if (end === undefined || !positive(limit) || limit > 100) return;
    const start = Math.max(0, end - limit);
    return { records: this.#records.slice(start, end).reverse(), ...(start > 0 ? { nextCursor: this.#records[start].frameId } : {}) };
  }

  recallCall(stepId?: string): string | undefined {
    return this.recall?.stepId === undefined || this.recall.stepId === stepId ? this.recall?.callId : undefined;
  }
}

/** Built during seed validation/append, discarded with this Journal on rewind or close.
 * One reference per committed capture, no pixels. Per-event cost depends only on that result
 * and outstanding recalls. Listing and lookup never read archived events. */
export class ToolImageIndex {
  readonly #streams = new Map<string, Stream>();
  readonly #pending = new Set<Stream>();
  readonly #calls = new Map<string, { name: string; pluginId: string }>();

  stream(sessionId: string, pluginId: string, name: string): ToolImageStream | undefined {
    return this.#streams.get(JSON.stringify([sessionId, pluginId, name]));
  }

  *streams(sessionId: string): Iterable<ToolImageStream> {
    for (const stream of this.#streams.values()) if (stream.sessionId === sessionId) yield stream;
  }

  apply(event: SessionEventEnvelopeV1): void {
    if (this.#pending.size && (event.type === "step/start" || event.type === "turn/end")) {
      const stepId = (event.data as { stepId?: string }).stepId;
      for (const stream of this.#pending) {
        if (stepId && stream.recall && !stream.recall.stepId) stream.recall.stepId = stepId;
        else {
          stream.recall = undefined;
          this.#pending.delete(stream);
        }
      }
    }
    if (event.type !== "tool/call" && event.type !== "tool/result" && event.type !== "tool/recovery-outcome") return;
    if (!record(event.data)) return;
    const { status, pluginId, name, callId, modelOutput, artifacts } = event.data;
    if (typeof callId !== "string") return;
    if (event.type === "tool/call") {
      if (typeof pluginId === "string" && typeof name === "string") this.#calls.set(callId, { name, pluginId });
      return;
    }
    const call = this.#calls.get(callId);
    this.#calls.delete(callId);
    if (event.type !== "tool/result" || event.surface?.kind !== "append" || status !== "completed"
      || !call || call.pluginId !== pluginId || call.name !== name || !Array.isArray(modelOutput) || !Array.isArray(artifacts)) return;
    for (const block of modelOutput) {
      if (!isToolImageBlock(block)) continue;
      const tag = block.imageHistory;
      if (tag.pluginId !== pluginId || tag.name !== name || !artifacts.some(item => sameToolImageArtifact(block.artifact, item))) continue;
      const key = JSON.stringify([tag.sessionId, pluginId, name]);
      let stream = this.#streams.get(key);
      if (tag.kind === "capture") {
        if (!stream) this.#streams.set(key, stream = new Stream(tag.sessionId, tag.pluginId, tag.name, tag.limit));
        stream.capture(block, callId);
      } else if (stream && sameToolImageArtifact(block.artifact, stream.get(tag.frameId)?.artifact)) {
        stream.recall = { callId, frameId: tag.frameId };
        this.#pending.add(stream);
      }
    }
  }
}
