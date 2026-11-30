import { MAIN_AGENT_DESCRIPTOR } from "./descriptor.js";
import { AgentRegistryService } from "./registry.js";
import { MainAgentInbox } from "./inbox.js";
import type { CordisContext } from "@actspace/cordis-adapter";
import type { SessionHandle } from "@actspace/session-persistence";

export function apply(ctx: CordisContext): void {
  const service = new AgentRegistryService(ctx as never);
  // Behavior only, never classes: a copied plugin bundles its own classes, so handing one out breaks `new` and `instanceof`.
  ctx.provide?.("core.agent", Object.freeze({ MAIN_AGENT_DESCRIPTOR, registry: service, createInbox: (session: SessionHandle) => new MainAgentInbox(session) }));
}
