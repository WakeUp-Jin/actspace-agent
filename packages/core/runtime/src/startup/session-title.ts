import type { ApplicationEvents } from "@actspace/agent-service";
import { containNotification, requireService, type CordisContext } from "@actspace/cordis-adapter";
import { completeAuxiliaryText, EMPTY_LLM_USAGE, LLM_AUXILIARY_REQUESTS_SERVICE, LLM_SERVICE, type AuxiliaryRequestAttempt } from "@actspace/llm-service";
import type { ContextTextGetter } from "@actspace/shared";
import { isRecord } from "@actspace/shared/host-protocol";
import { coreEvent, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { isDelegatedSession, sideChatParentId } from "@actspace/shared/session-list-page";
import { SESSION_RUNTIME_SERVICE } from "../service-keys.js";

type Submission = Parameters<ApplicationEvents["application/run-preparing"]>[0];

/** Host tasks carry either plain input or the original composer value. Prepared blocks can contain file and reply excerpts. */
function userText(content: RuntimeJsonValue): string {
  const value = isRecord(content) && content.kind === "composer-task" && isRecord(content.original)
    ? content.original.userInput : content;
  return typeof value === "string" ? value.trim().slice(0, 4000) : "";
}

function brief(text: string): string {
  const first = text.split(/[\r\n]|(?<=[。！？!?])|(?<=\.)\s/u, 1)[0]!.replace(/\s+/gu, " ").trim();
  const chars = Array.from(first || text);
  return chars.length <= 48 ? chars.join("") : chars.slice(0, 47).join("") + "…";
}

/** Only active jobs hold a Session open. Preparation depends on the submitted input, never the length of the Journal. */
export function observeSessionTitles(ctx: CordisContext, textsForSession: (sessionId: string) => Promise<ContextTextGetter>) {
  const sessions = requireService(ctx, SESSION_RUNTIME_SERVICE, "Session title");
  const llm = requireService(ctx, LLM_SERVICE, "Session title");
  const recorder = requireService(ctx, LLM_AUXILIARY_REQUESTS_SERVICE, "Session title");
  const jobs = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const unpin = sessions.addPin(id => jobs.has(id));
  let disposed = false;

  async function complete({ sessionId, model }: Submission["input"], text: string, signal: AbortSignal) {
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    const getText = await Promise.race([textsForSession(sessionId), aborted]);
    signal.throwIfAborted();
    const prepared = llm.prepare({ sessionId, routeId: "utility", model: model ?? "default", signal, messages: [
      { role: "system", content: getText("prompt/session-title") },
      { role: "user", content: text },
    ] });
    let started: Promise<AuxiliaryRequestAttempt> | undefined;
    const request = completeAuxiliaryText(prepared, {
      recorder: { start: input => { started = recorder.start(input); return started; } },
      owner: { sessionId, purpose: "session-title" }, signal, maxTextLength: 1024,
    });
    try {
      const result = await Promise.race([request, aborted]);
      return result.text.trim().replace(/^[\s'"`“”]+|[\s'"`“”]+$/gu, "").replace(/\s+/gu, " ").slice(0, 160);
    } finally {
      // A provider may ignore abort. Release the route and settle the durable attempt before closing the Session.
      // Both operations are idempotent if the provider returns later.
      if (signal.aborted) {
        prepared.release();
        await (await started)?.finish({ status: "aborted", usage: EMPTY_LLM_USAGE });
      }
    }
  }

  async function generate({ session, input }: Submission, text: string, controller: AbortController) {
    const timeout = new AbortController();
    const deadline = setTimeout(() => timeout.abort(), 30_000);
    let generated = "";
    try { generated = await complete(input, text, AbortSignal.any([controller.signal, timeout.signal])); }
    catch { /* Missing policy, model errors and timeouts all fall back to the submitted text. */ }
    finally { clearTimeout(deadline); }
    if (controller.signal.aborted || disposed) return;
    const title = generated || brief(text);
    // No await between checking the live projection and joining the same append queue as manual renames.
    if (sessions.snapshot(session).metadata.title !== null) return;
    const event = await session.append(coreEvent("session/title-set", { title }));
    await session.flush(event.seq);
  }

  const prepare = ctx.on?.("application/run-preparing", containNotification(ctx, ({ session, input, snapshot }: Submission) => {
    if (disposed || snapshot.metadata.title !== null || jobs.has(input.sessionId) || snapshot.harnessEngineer || snapshot.space ||
        isDelegatedSession(snapshot.lineage) || sideChatParentId(snapshot.lineage) !== undefined) return;
    const text = userText(input.content);
    if (!text) return;
    const controller = new AbortController();
    const done = generate({ session, input, snapshot }, text, controller).finally(() => {
      jobs.delete(input.sessionId);
      sessions.requestSweep();
    });
    jobs.set(input.sessionId, { controller, done });
    return done;
  }));
  const rename = ctx.on?.("application/title-changing", containNotification(ctx, ({ sessionId }: { sessionId: string }) => {
    jobs.get(sessionId)?.controller.abort();
  }));

  return async () => {
    disposed = true;
    if (typeof prepare === "function") prepare();
    if (typeof rename === "function") rename();
    for (const job of jobs.values()) job.controller.abort();
    await Promise.allSettled(Array.from(jobs.values(), job => job.done));
    unpin();
  };
}
