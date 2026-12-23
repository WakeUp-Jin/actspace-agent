import type { SessionJournal, ToolImageStream } from "@actspace/session-journal";
import type { ArtifactResolver, Context } from "./types.js";

// Even if all recent files have been removed, bound failed lookups as well as successful ones.
const MAX_CANDIDATES = 12;
type Candidate = NonNullable<ReturnType<ToolImageStream["match"]>>;
type Group = {
  readonly stream: ToolImageStream;
  readonly recent: Candidate[];
  readonly recallCall?: string;
  recall?: Candidate;
};

/** Collect references in the existing Surface conversion pass, never from the archive or another Session.
 * Only a bounded suffix of the visible captures and one explicit recall reach the artifact resolver. */
export class ToolImageSelection {
  readonly #groups: Group[] = [];
  readonly #eligible = new Map<string, Group>();
  readonly #selected = new Set<object>();
  readonly #unavailable = new Set<object>();

  constructor(context: Context, index?: SessionJournal["toolImages"]) {
    if (!index) return;
    for (const stream of index.streams(context.request.sessionId)) {
      if (!context.content.tools.some(tool => tool.name === stream.name)) continue;
      const recallCall = stream.recallCall(context.request.stepId);
      const group: Group = { stream, recent: [], recallCall };
      this.#groups.push(group);
      for (const record of stream.page(MAX_CANDIDATES)!.records) this.#eligible.set(record.callId, group);
      if (recallCall) this.#eligible.set(recallCall, group);
    }
  }

  consider(callId: unknown, block: unknown): void {
    if (typeof callId !== "string") return;
    const group = this.#eligible.get(callId);
    if (!group) return;
    const candidate = group.stream.match(callId, block);
    if (!candidate) return;
    this.#eligible.delete(callId);
    if (candidate.block.imageHistory.kind === "recall") {
      if (group.recallCall === callId) group.recall = candidate;
    } else {
      group.recent.push(candidate);
    }
  }

  async select(resolve?: ArtifactResolver): Promise<void> {
    for (const { stream, recent, recall } of this.#groups) {
      const seen = new Set<string>();
      const include = async ({ block, original }: Candidate) => {
        if (seen.has(original.frameId)) return false;
        try {
          const file = await resolve?.(original.sessionId, original.artifact.artifactId, original);
          if (file?.mediaType === original.artifact.mediaType) {
            this.#selected.add(block);
            seen.add(original.frameId);
            return true;
          }
        } catch { /* Integrity, ownership and missing-file failures have the same safe message. */ }
        this.#unavailable.add(block);
        return false;
      };
      // Retrying the same Step sees the same recall. A duplicate is shown at its recall result only.
      let slots = stream.limit;
      if (recall && await include(recall)) slots--;
      for (let i = recent.length - 1; i >= 0 && slots > 0; i--) {
        const candidate = recent[i];
        if (seen.has(candidate.original.frameId) || await include(candidate)) slots--;
      }
    }
  }

  status(block: object): "selected" | "unavailable" | "omit" {
    return this.#selected.has(block) ? "selected" : this.#unavailable.has(block) ? "unavailable" : "omit";
  }
}
