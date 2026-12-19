import { requireService, serviceKey } from "@actspace/cordis-adapter";
import { sessionAgentOwner, type ContextTextsService } from "@actspace/shared";
import { SIDE_CHAT_PROMPT } from "./prompt.js";
import { ACTSPACE_SERVICE_IDS, containNotification, getService, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { PROMPT_HOST_PORT } from "@actspace/prompt";
import type { SessionHeaderV1 } from "@actspace/session-journal";
import { PLUGIN_ID, PROMPT_ID, SIDE_CHAT_SECTION } from "./prompt.js";

type OpenSession = { readonly header: SessionHeaderV1 };
type SessionRuntime = { getOpen(sessionId: string): OpenSession | undefined; snapshot(session: OpenSession): { readonly ownerAgentId?: string } };
/** 这个包用到的 `session.runtime`：看打开着的会话的 header 和它属于哪个 Agent。 */
export const SIDE_CHAT_SESSIONS_VIEW = serviceView<SessionRuntime>(ACTSPACE_SERVICE_IDS.sessionRuntime);

export const inject = Object.freeze(["context.texts", "session.runtime", "actspace.host.prompt"]);

export type SideChatConfig = {
  /** Set on a Harness copy: it only serves the sessions that Harness runs. Absent on a Host row, which serves every session. */
  readonly harnessId?: string;
};
/** Sessions without an owner Agent run on the base Harness. */
const BASE_HARNESS_ID = "main";

/** Gives every live side chat its boundary prompt; nothing is written to the Journal. */
export class SideChatService {
  private readonly registrations = new Map<string, () => void>();
  private readonly removeListeners: Array<() => void> = [];

  constructor(private readonly ctx: CordisContext, private readonly config: SideChatConfig = {}) {
    const created = ctx.on?.("session/created", containNotification(ctx, (payload: { sessionId: string }) => this.attach(payload.sessionId)));
    const disposed = ctx.on?.("session/disposed", containNotification(ctx, (payload: { sessionId: string }) => this.detach(payload.sessionId)));
    for (const remove of [created, disposed]) if (typeof remove === "function") this.removeListeners.push(remove as () => void);
  }

  isAttached(sessionId: string): boolean { return this.registrations.has(sessionId); }

  private attach(sessionId: string): void {
    if (this.registrations.has(sessionId)) return;
    const runtime = getService(this.ctx, SIDE_CHAT_SESSIONS_VIEW);
    const session = runtime?.getOpen(sessionId);
    if (session?.header.lineage?.origin !== "side-chat") return;
    // Every Harness copy hears every session; only the one that runs this session's Agent gives it the prompt.
    if (this.config.harnessId !== undefined && (sessionAgentOwner(runtime!.snapshot(session).ownerAgentId) ?? BASE_HARNESS_ID) !== this.config.harnessId) return;
    const extensions = getService(this.ctx, PROMPT_HOST_PORT)?.extensions;
    if (!extensions) throw new Error("Side chat prompt requires actspace.host.prompt extensions.");
    this.registrations.set(sessionId, extensions.registerMainSession(sessionId, {
      id: PROMPT_ID, owner: PLUGIN_ID, order: 100, criticality: "optional", fields: ["system"],
      get: (_context, write) => { write({ system: { sections: [{ id: PROMPT_ID, owner: PLUGIN_ID, order: 4900, content: SIDE_CHAT_SECTION, entry: { id: `system/${PROMPT_ID}` } }], modelFacts: [] } }); },
    }));
  }

  private detach(sessionId: string): void {
    this.registrations.get(sessionId)?.();
    this.registrations.delete(sessionId);
  }

  dispose(): void {
    for (const remove of this.removeListeners.splice(0)) remove();
    for (const remove of this.registrations.values()) remove();
    this.registrations.clear();
  }
}

export function apply(ctx: CordisContext, config: SideChatConfig = {}): void {
  const texts = requireService(ctx, serviceKey<ContextTextsService>("context.texts"), "Session prompt");
  const removeText = texts.register({ id: `system/${PROMPT_ID}`, text: SIDE_CHAT_PROMPT, variables: [], resident: false, owner: { kind: "builtin", pluginId: PLUGIN_ID } });
  ctx.effect?.(() => removeText, "session-prompt.text");
  const service = new SideChatService(ctx, config);
  ctx.provide?.("side-chat", service);
  ctx.effect?.(() => () => service.dispose(), "side-chat");
}
