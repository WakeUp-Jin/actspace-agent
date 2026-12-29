import { skillBody, skillDescription, skillMarkdown } from "./skill.js";
import {
  ACTSPACE_SERVICE_DEFINITIONS, ACTSPACE_SERVICE_IDS, bindServiceType, getService, provideService,
  requireService, serviceKey, serviceView, type CordisContext,
} from "@actspace/cordis-adapter";
import { COMPUTER_USE_HOST_PORT_ID, isComputerUseAction, type ComputerUseHostPort } from "@actspace/computer-use";
import type { SessionHandle } from "@actspace/session-persistence";
import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { TOOL_RUNTIME_SERVICE, type ToolRegistrationHandle } from "@actspace/tool-runtime";
import { definition } from "./definition.js";
import { computerUseExecutor } from "./executor.js";
import { TEXTS } from "./texts.js";

export const COMPUTER_USE_HOST_PORT = serviceKey<ComputerUseHostPort>(COMPUTER_USE_HOST_PORT_ID);
export const COMPUTER_USE_SESSIONS_VIEW = serviceView<{ getOpen(sessionId: string): SessionHandle | undefined }>(ACTSPACE_SERVICE_IDS.sessionRuntime);
const textsService = serviceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID);
export const COMPUTER_USE_SERVICE = bindServiceType<{
  readonly definitions: readonly (typeof definition)[];
  readonly registrations: readonly ToolRegistrationHandle[];
}>(ACTSPACE_SERVICE_DEFINITIONS.computerUse);

export function apply(ctx: CordisContext): void {
  const runtime = requireService(ctx, TOOL_RUNTIME_SERVICE, "computer-use");
  const host = getService(ctx, COMPUTER_USE_HOST_PORT);
  if (!host) {
    provideService(ctx, COMPUTER_USE_SERVICE, Object.freeze({ definitions: [], registrations: [] }));
    return;
  }
  const sessions = requireService(ctx, COMPUTER_USE_SESSIONS_VIEW, "computer-use");
  const texts = requireService(ctx, textsService, "computer-use");
  if (!ctx.effect) throw new Error("Computer Use requires a disposable Harness.");
  for (const text of TEXTS) ctx.effect(() => texts.register(text));
  ctx.effect(() => texts.register({
    id: "skills/computer-use", text: skillMarkdown, variables: [], resident: true, residentText: skillDescription,
    owner: { kind: "builtin", pluginId: definition.pluginId, embeddedSkill: true },
  }));
  const lifetime = new AbortController();
  const registration = runtime.register({
    definition,
    executor: computerUseExecutor({
      host, skill: skillBody, signal: lifetime.signal, getText: (id, variables) => texts.get(id, variables),
      journal: id => sessions.getOpen(id)?.journal,
    }),
    permission: {
      extractResources: () => [],
      // Desktop grants a single window and mode. Prompting on every input would steal focus.
      // The Host rechecks the local run and live grant before allowing device access.
      evaluate: args => isComputerUseAction(args) ? { kind: "allow" }
        : { kind: "deny", code: "invalid_action", reason: texts.get("message/computer-use/invalid") },
    },
  });
  ctx.effect(() => async () => {
    lifetime.abort();
    await registration.dispose();
  }, "computer-use");
  provideService(ctx, COMPUTER_USE_SERVICE, Object.freeze({ definitions: [definition], registrations: [registration] }));
}
