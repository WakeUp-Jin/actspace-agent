import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { requireService as requireTextsService, serviceKey as textsServiceKey } from "@actspace/cordis-adapter";
import { TEXTS } from "./texts.js";
import { ACTSPACE_SERVICE_IDS, containNotification, getService, provideService, requireService, serviceKey, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import type { SessionHandle } from "@actspace/session-persistence";
import { coreEvent, type RuntimeJsonValue, type RuntimeRunTurnRequest, type RuntimeSessionSnapshot } from "@actspace/shared/runtime-v2";
import { LLM_AUXILIARY_REQUESTS_SERVICE, LLM_SERVICE } from "@actspace/llm-service";
import { resolveText } from "./texts.js";
import { completeText } from "./complete-text.js";

/** Optional Desktop behavior. Owns background requests and synchronous rename cancellation. */
export class SessionTitleBehavior {
  readonly #titleJobs = new Map<string, { controller: AbortController; done: Promise<void> }>();
  #disposed = false;
  readonly #snapshot: (session: SessionHandle) => RuntimeSessionSnapshot;
  readonly #complete: (input: Parameters<typeof completeText>[1]) => ReturnType<typeof completeText>;
  constructor(snapshot: (session: SessionHandle) => RuntimeSessionSnapshot, complete: (input: Parameters<typeof completeText>[1]) => ReturnType<typeof completeText>, private readonly getText?: import("@actspace/shared").ContextTextGetter, private readonly sessionPolicy?: (sessionId: string) => Promise<string>) { this.#snapshot = snapshot; this.#complete = complete; }
  get busy(): boolean { return this.#titleJobs.size > 0; }
  cancel(sessionId: string): void { this.#titleJobs.get(sessionId)?.controller.abort(); }
  prepare(session: SessionHandle, input: RuntimeRunTurnRequest, snapshot: RuntimeSessionSnapshot) {
    if (!this.#disposed && snapshot.metadata.title === null && !this.#titleJobs.has(input.sessionId)) {
      const title = titleFromContent(input.content);
      if (title !== null) {
        const controller = new AbortController();
        const done = this.#generateTitle(session, input, title, controller.signal)
          .catch(() => undefined)
          .finally(() => this.#titleJobs.delete(input.sessionId));
        this.#titleJobs.set(input.sessionId, { controller, done });
      }
    }
  }
  async #generateTitle(session: SessionHandle, input: RuntimeRunTurnRequest, fallback: string, signal: AbortSignal): Promise<void> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    const cancel = () => controller.abort();
    signal.addEventListener("abort", cancel, { once: true });
    let title = fallback;
    try {
      const policy = this.sessionPolicy ? await this.sessionPolicy(input.sessionId) : resolveText("prompt/session-title", {}, this.getText);
      if (controller.signal.aborted || this.#disposed) return;
      const result = await this.#complete({ sessionId: input.sessionId, purpose: "utility", model: input.model, signal: controller.signal, messages: [
        { role: "system", content: policy },
        { role: "user", content: textFromContent(input.content).slice(0, 4000) },
      ] });
      title = result.text.trim().replace(/^[\s'\"`“”]+|[\s'\"`“”]+$/g, "").replace(/\s+/g, " ").slice(0, 160) || fallback;
    } catch {
      // A failed utility request must not fail the main Agent run.
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
    }
    // Rename cancels synchronously, before its first await. Append queues before
    // any later rename, so an explicit user title always wins.
    if (!signal.aborted && !this.#disposed && this.#snapshot(session).metadata.title === null) {
      await session.append(coreEvent("session/title-set", { title }));
      await session.flush();
    }
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    const jobs = [...this.#titleJobs.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.allSettled(jobs.map(job => job.done));
  }
}

export const DESKTOP_TITLES_SERVICE = serviceKey<SessionTitleBehavior>("desktop.titles");
/** 标题生成用到的 `session.runtime`：只要快照。 */
export const TITLE_SESSIONS_VIEW = serviceView<{ snapshot(session: SessionHandle): RuntimeSessionSnapshot }>(ACTSPACE_SERVICE_IDS.sessionRuntime);
export const TITLE_RUNTIME_VIEW = serviceView<{ runs: { inspectCapability<T, R>(key: import("@actspace/cordis-adapter").ServiceKey<T>, inspect: (service: T | undefined) => R, sessionId?: string, options?: { readonly requireSession?: boolean }): Promise<R> } }>(ACTSPACE_SERVICE_IDS.agentRuntime);

export const inject = ["context.texts", "session.runtime", "agent.runtime", "llm.service", "llm.auxiliary-requests"];
export function apply(ctx: CordisContext): void {
  const sessions = requireService(ctx, TITLE_SESSIONS_VIEW, "Session title");
  const llm = requireService(ctx, LLM_SERVICE, "Session title");
  const recorder = getService(ctx, LLM_AUXILIARY_REQUESTS_SERVICE);
  if (!recorder) throw new Error("Session title requires llm.auxiliary-requests");
  const texts = requireTextsService(ctx, textsServiceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), "desktop-app");
  if (!ctx.effect) throw new Error("Context text registration requires effect.");
  for (const entry of TEXTS) ctx.effect(() => texts.register(entry));
  const runtime = requireService(ctx, TITLE_RUNTIME_VIEW, "Session title");
  // Accepted Session work acquires its owner's Harness, or follows the active Run's generation.
  // Failure uses the existing first-message title, never another Agent's policy.
  const policy = (sessionId: string) => runtime.runs.inspectCapability(textsServiceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), scoped => {
    if (!scoped) throw new Error("这条会话的 Agent 尚未提供标题提示词。");
    return scoped.get("prompt/session-title");
  }, sessionId, { requireSession: true });
  const titles = new SessionTitleBehavior(session => sessions.snapshot(session), input => completeText(llm, { ...input, auxiliary: { recorder, owner: { sessionId: input.sessionId!, purpose: "session-title" } } }), undefined, policy);
  provideService(ctx, DESKTOP_TITLES_SERVICE, titles);
  ctx.on?.("application/run-preparing", containNotification(ctx, (event: { session: SessionHandle; input: RuntimeRunTurnRequest; snapshot: RuntimeSessionSnapshot }) => titles.prepare(event.session, event.input, event.snapshot)));
  ctx.on?.("application/title-changing", containNotification(ctx, (event: { sessionId: string }) => titles.cancel(event.sessionId)));
  ctx.effect?.(() => () => titles.dispose(), "desktop.titles");
}

function titleFromContent(value: RuntimeJsonValue): string | null {
  const raw = textFromContent(value);
  const normalized = raw.trim().replace(/\s+/g, " ");
  if (!normalized) return null;
  return normalized.length <= 48 ? normalized : `${normalized.slice(0, 47)}...`;
}

function textFromContent(value: RuntimeJsonValue): string {
  if (value && typeof value === "object" && !Array.isArray(value) && "kind" in value && value.kind === "composer-task") return textFromContent((value as { prepared: RuntimeJsonValue }).prepared);
  return typeof value === "string" ? value : Array.isArray(value) ? value.flatMap((item) => item !== null && typeof item === "object" && !Array.isArray(item) && item.type === "text" && typeof item.text === "string" ? [item.text] : []).join(" ") : "";
}

