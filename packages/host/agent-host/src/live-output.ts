import { HostError, HostRequestError, isRecord } from "@actspace/shared/host-protocol";
import { LiveOutputBuffer, type LiveOutputPage } from "@actspace/shared/runtime-v2";
/**
 * Transient text until the journal records the completed message (agent-spec-live-assistant-stream §5).
 * Pages are addressed by revision, so a message settling between pages never shifts what a client reads next.
 */
export class HostLiveOutput {
  readonly #buffer = new LiveOutputBuffer();
  // Constant work per frame. Keep only labels for up to 200 running children, never their arguments or text.
  readonly #children = new Map<string, { parent: string; run: string; model?: string; activity: string }>();
  childActivity(parent: string, id: string) {
    const entry = this.#children.get(id);
    return entry?.parent === parent ? entry : undefined;
  }
  /** Returns the live revision of a text/reasoning delta, null for other events. */
  accept(event: unknown): number | null {
    if (isRecord(event) && typeof event.parentSessionId === "string" && typeof event.sessionId === "string" && typeof event.agentRunId === "string") {
      const { sessionId: id, parentSessionId: parent, agentRunId: run } = event;
      let entry = this.#children.get(id);
      if (event.kind === "run-state" && ["completed", "failed", "aborted", "step-limit"].includes(String(event.message))) {
        if (entry?.run === run && entry.parent === parent) this.#children.delete(id);
      } else {
        if (!entry || entry.run !== run || entry.parent !== parent) {
          entry = { parent, run, activity: "正在思考" };
          this.#children.set(id, entry);
          if (this.#children.size > 200) this.#children.delete(this.#children.keys().next().value!);
        }
        if (event.kind === "run-state" && (event.message === "request-started" || event.message === "step-started")) {
          entry.activity = "正在思考";
          if (typeof event.model === "string" && event.model.trim()) entry.model = event.model;
        } else if (event.kind === "tool-prepared" || event.kind === "tool-started") entry.activity = "正在执行工具";
        else if (event.kind === "tool-finished" || event.kind === "reasoning-delta") entry.activity = "正在分析";
        else if (event.kind === "assistant-delta") entry.activity = "正在整理回复";
      }
    }
    return this.#buffer.accept(event);
  }
  settle(sessionId: string, messageId: string): void { this.#buffer.settle(sessionId, messageId); }
  describe(sessionId: string) { return this.#buffer.describe(sessionId); }
  page(sessionId: string, runId: string, afterRevision: number): LiveOutputPage {
    if (!Number.isSafeInteger(afterRevision) || afterRevision < 0) throw new HostRequestError("Invalid output revision");
    const page = this.#buffer.page(sessionId, runId, afterRevision);
    if (!page) throw new HostError("CONFLICT", "Output belongs to another Run; refresh snapshot", true);
    return page;
  }
  clear(sessionId: string, runId: string) {
    if (this.#children.get(sessionId)?.run === runId) this.#children.delete(sessionId);
    this.#buffer.clear(sessionId, runId);
  }
}

/** Inject as the tool environment's reportProgress. O(1) per update plus current observers. */
export function createToolProgressReporter(observations: Pick<import("./observation.js").HostObservations, "publish">) {
  return (update: Omit<import("@actspace/shared/host-protocol").HostToolProgress, "kind">) =>
    observations.publish(update.sessionId, { kind: "live", event: { ...update, kind: "tool-progress" } });
}
