import { UserContextTexts } from "./user-texts.js";
import { registerCoreTexts } from "./core-contributors.js";
import type { ContextTextsService } from "@actspace/shared";
import type { ContextRequest } from "@actspace/context-engine";
import type { PromptExtensionRegistry } from "./extensions.js";
import type { CordisContext } from "@actspace/cordis-adapter";
import { createCoreContributors } from "./core-contributors.js";
import { emptyRuntimePromptSource, type RuntimePromptSource } from "./host-context.js";
import { ACTSPACE_SERVICE_DEFINITIONS, bindServiceType, containNotification, requireService, Service, serviceKey } from "@actspace/cordis-adapter";
import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import type { CordisServiceContext } from "@actspace/cordis-adapter";

export const PROMPT_HOST_PORT_ID = "actspace.host.prompt" as const;

export type PromptHostPort = {
  readonly extensions?: PromptExtensionRegistry;
  readonly selectSystem?: (request: ContextRequest) => string | undefined;
  readonly workspaceRoot: string;
  /** `sessionId` is the session whose Turn asks; a Host uses it for rules that belong to the session, not the workspace. */
  readonly resolveSource?: (workspaceRoot: string, sessionId?: string) => RuntimePromptSource | Promise<RuntimePromptSource>;
  readonly resolveUserSource?: (sessionId?: string) => RuntimePromptSource | Promise<RuntimePromptSource>;
  readonly disabledSkillIds?: () => readonly string[];
};
export const PROMPT_HOST_PORT = serviceKey<PromptHostPort>(PROMPT_HOST_PORT_ID);

export type PromptRuntimeService = {
  readonly selectSystem?: (request: ContextRequest) => string | undefined;
  /** Session-owned turns release on turn/end; callers without a Session use the 256-entry fallback. */
  readonly resolveForTurn: (workspaceRoot: string, turnId: string, chat: boolean, sessionId?: string) => Promise<RuntimePromptSource>;
  readonly source: RuntimePromptSource;
  readonly resolveSource: (workspaceRoot: string, sessionId?: string) => Promise<RuntimePromptSource>;
  readonly createCoreContributors: typeof createCoreContributors;
};
export const PROMPT_RUNTIME_SERVICE = bindServiceType<PromptRuntimeService>(ACTSPACE_SERVICE_DEFINITIONS.systemPrompt);

/** Cordis owner for prompt source cache and core contributor factory. */
export class SystemPromptService extends Service implements PromptRuntimeService {
  static inject = Object.freeze([PROMPT_HOST_PORT_ID]);
  readonly selectSystem?: (request: ContextRequest) => string | undefined;
  readonly resolveForTurn: (workspaceRoot: string, turnId: string, chat: boolean, sessionId?: string) => Promise<RuntimePromptSource>;
  readonly source: RuntimePromptSource;
  readonly resolveSource: (workspaceRoot: string, sessionId?: string) => Promise<RuntimePromptSource>;
  readonly createCoreContributors = createCoreContributors;
  private userTexts?: UserContextTexts;
  private disposed = false;
  private readonly cache = new Map<string, {
    sessionId?: string; turnId: string; pending: Promise<RuntimePromptSource>;
    disabled?: readonly string[]; view?: { source: RuntimePromptSource; filtered: RuntimePromptSource };
  }>();

  constructor(ctx: CordisServiceContext, source: RuntimePromptSource, host: PromptHostPort, texts?: ContextTextsService) {
    super(ctx, PROMPT_RUNTIME_SERVICE.id);
    const userTexts = texts ? new UserContextTexts(texts) : undefined;
    this.userTexts = userTexts;
    this.source = source;
    this.selectSystem = host.selectSystem;
    this.resolveSource = async (workspaceRoot, sessionId) => await host.resolveSource?.(workspaceRoot, sessionId) ?? emptyRuntimePromptSource();
    this.resolveForTurn = (workspaceRoot, turnId, chat, sessionId) => {
      const key = `${sessionId ?? ""}\0${workspaceRoot}\0${turnId}\0${chat}`;
      let entry = this.cache.get(key);
      if (!entry) {
        const disabled = chat ? undefined : host.disabledSkillIds?.();
        const pending = Promise.resolve(chat ? host.resolveUserSource?.(sessionId) ?? emptyRuntimePromptSource() : this.resolveSource(workspaceRoot, sessionId)).then(source => {
          if (source.warnings.length) throw new Error(`Context rules source failed: ${source.warnings.join("; ")}`);
          return source;
        });
        entry = { sessionId, turnId, pending, disabled: disabled?.length ? [...disabled] : undefined };
        this.cache.set(key, entry);
        if (this.cache.size > 256) this.cache.delete(this.cache.keys().next().value!);
      }
      const turn = entry;
      return turn.pending.then(async raw => {
        // Keep the text registry complete. Only the model's view of the merged
        // project, package and global catalog is filtered, once per generation.
        const source = userTexts ? await userTexts.resolve(raw) : raw;
        if (!turn.disabled) return source;
        if (turn.view?.source === source) return turn.view.filtered;
        const skills = source.skills.withoutDisabled(turn.disabled);
        const filtered = skills === source.skills ? source : { ...source, skills };
        turn.view = { source, filtered };
        return filtered;
      });
    };
    // Terminal journal facts also cover cancellation/recovery, unlike agent/turn-stopping.
    // Scan at most 256 entries, independent of journal length. Session ownership keeps
    // a fork's copied turn/end from evicting its still-running parent's source.
    const service = this;
    const removeEvents = ctx.on?.("session/event", containNotification({ logger: ctx.logger }, function (this: { sessionId?: string } | undefined, payload: unknown) {
      const event = payload as SessionEventEnvelopeV1;
      if (event.type !== "turn/end" || !this?.sessionId) return;
      const turnId = (event.data as { turnId?: string }).turnId;
      for (const [key, entry] of service.cache) {
        if (entry.sessionId === this.sessionId && entry.turnId === turnId) service.cache.delete(key);
      }
    }));
    ctx.effect?.(() => () => { if (typeof removeEvents === "function") removeEvents(); }, "prompt.runtime.events");
    ctx.effect?.(() => () => { this.disposed = true; this.cache.clear(); userTexts?.dispose(); }, "prompt.runtime.cache");
  }
  async initializeGlobals(source: RuntimePromptSource): Promise<void> {
    if (source.warnings.length) throw new Error(`Context global source failed: ${source.warnings.join("; ")}`);
    const globalSkills = await source.loadGlobalSkills?.();
    if (this.disposed || this.cache.size > 0) return;
    await this.userTexts?.resolve({ ...source, ...(globalSkills ? { globalSkills, skillsLoaded: true } : {}) });
  }
}

export async function apply(ctx: CordisContext): Promise<void> {
  const host = requireService(ctx, PROMPT_HOST_PORT, "Prompt plugin");
  const source = await host.resolveUserSource?.() ?? emptyRuntimePromptSource();
  const texts = requireService(ctx, serviceKey<ContextTextsService>("context.texts"), "Prompt plugin");
  const removeCore = registerCoreTexts(texts);
  ctx.effect?.(() => removeCore, "prompt.core-texts");
  const service = new SystemPromptService(ctx as never, source, host, texts);
  void service.initializeGlobals(source).catch(error => ctx.logger?.error("Global context text registration failed: %s", error));
}
