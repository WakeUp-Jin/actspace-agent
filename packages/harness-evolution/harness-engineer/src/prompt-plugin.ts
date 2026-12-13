import { DEFAULT_AGENT_ID } from "@actspace/shared";
import { ACTSPACE_SERVICE_IDS, containNotification, getService, requireService, serviceKey, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { PROMPT_HOST_PORT } from "@actspace/prompt";
import type { SessionHeaderV1 } from "@actspace/session-journal";
import { HARNESS_ENGINEER_PROMPT_PLUGIN_ID, HARNESS_ENGINEER_PROMPT_ID, HARNESS_ENGINEER_PROMPT, HARNESS_ENGINEER_SECTION } from "./engineer-prompt.js";

type OpenSession = { readonly header: SessionHeaderV1 };
type SessionRuntime = { getOpen(sessionId: string): OpenSession | undefined; snapshot(session: OpenSession): { readonly ownerAgentId?: string } };
/** 这个插件用到的 `session.runtime`：看打开着的会话的 header 和它属于哪个 Agent。 */
export const HARNESS_ENGINEER_SESSIONS_VIEW = serviceView<SessionRuntime>(ACTSPACE_SERVICE_IDS.sessionRuntime);

export const inject = Object.freeze(["context.texts", "session.runtime", "actspace.host.prompt"]);

export type HarnessEngineerPromptConfig = {
  /** Set on a Harness copy: it only serves the sessions that Harness runs. Absent on a Host row, which serves every session. */
  readonly harnessId?: string;
};
/** Sessions without an owner Agent run on the base Harness. */
const BASE_HARNESS_ID = "main";

/** 只给带 Harness 工程师标记的会话注册系统提示词；别的会话不受影响，Journal 里什么也不写。做法同侧边对话插件。 */
export class HarnessEngineerPrompt {
  readonly #registrations = new Map<string, () => void>();
  readonly #removeListeners: Array<() => void> = [];

  constructor(private readonly ctx: CordisContext, private readonly config: HarnessEngineerPromptConfig = {}) {
    const created = ctx.on?.("session/created", containNotification(ctx, (payload: { sessionId: string }) => this.#attach(payload.sessionId)));
    const disposed = ctx.on?.("session/disposed", containNotification(ctx, (payload: { sessionId: string }) => this.#detach(payload.sessionId)));
    for (const remove of [created, disposed]) if (typeof remove === "function") this.#removeListeners.push(remove as () => void);
  }

  isAttached(sessionId: string): boolean { return this.#registrations.has(sessionId); }

  #attach(sessionId: string): void {
    if (this.#registrations.has(sessionId)) return;
    const runtime = getService(this.ctx, HARNESS_ENGINEER_SESSIONS_VIEW);
    const session = runtime?.getOpen(sessionId);
    if (!session?.header.harnessEngineer) return;
    // Every Harness copy hears every session; only the one that runs this session's Agent gives it the prompt.
    if (this.config.harnessId !== undefined) {
      const owner = runtime!.snapshot(session).ownerAgentId ?? DEFAULT_AGENT_ID;
      if ((owner === DEFAULT_AGENT_ID ? BASE_HARNESS_ID : owner) !== this.config.harnessId) return;
    }
    const extensions = getService(this.ctx, PROMPT_HOST_PORT)?.extensions;
    if (!extensions) throw new Error("Harness 工程师提示词需要 actspace.host.prompt 的扩展点。");
    this.#registrations.set(sessionId, extensions.registerMainSession(sessionId, {
      id: HARNESS_ENGINEER_PROMPT_ID, owner: HARNESS_ENGINEER_PROMPT_PLUGIN_ID, order: 100, criticality: "optional", fields: ["system"],
      get: (_context, write) => { write({ system: { sections: [{ id: HARNESS_ENGINEER_PROMPT_ID, owner: HARNESS_ENGINEER_PROMPT_PLUGIN_ID, order: 4950, content: HARNESS_ENGINEER_SECTION, entry: { id: `system/${HARNESS_ENGINEER_PROMPT_ID}` } }], modelFacts: [] } }); },
    }));
  }

  #detach(sessionId: string): void {
    this.#registrations.get(sessionId)?.();
    this.#registrations.delete(sessionId);
  }

  dispose(): void {
    for (const remove of this.#removeListeners.splice(0)) remove();
    for (const remove of this.#registrations.values()) remove();
    this.#registrations.clear();
  }
}

export function apply(ctx: CordisContext, config: HarnessEngineerPromptConfig = {}): void {
  const texts = requireService(ctx, serviceKey<import("@actspace/shared").ContextTextsService>("context.texts"), "Harness engineer prompt");
  const removeText = texts.register({ id: `system/${HARNESS_ENGINEER_PROMPT_ID}`, text: HARNESS_ENGINEER_PROMPT, variables: [], resident: false, owner: { kind: "builtin", pluginId: HARNESS_ENGINEER_PROMPT_PLUGIN_ID } });
  ctx.effect?.(() => removeText, "harness-engineer.text");
  const prompt = new HarnessEngineerPrompt(ctx, config);
  ctx.provide?.("harness-engineer-prompt", prompt);
  ctx.effect?.(() => () => prompt.dispose(), "harness-engineer-prompt");
}
