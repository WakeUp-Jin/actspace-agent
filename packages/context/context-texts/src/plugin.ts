import { getService, provideService, type CordisContext } from "@actspace/cordis-adapter";
import { ContextTextRegistry } from "./registry.js";
import { CONTEXT_TEXTS_HOST_PORT, CONTEXT_TEXTS_SERVICE } from "./types.js";
import { CONTEXT_TEXTS_HOST_PORT_ID } from "./ids.js";

/** The Host publishes the hub as this port; the Host row and every Harness copy of this plugin read it. */
export const inject = [CONTEXT_TEXTS_HOST_PORT_ID];

export type ContextTextsConfig = {
  /** Set on a Harness copy: the Harness this copy belongs to. Absent on the Host row. */
  readonly harnessId?: string;
};

/**
 * Host row (no `harnessId`): the Host's view, which reads the base Harness's texts.
 * Harness copy (`harnessId`): that Harness's own table over the same hub, so two Harnesses with different
 * context files each keep theirs. Nothing is stored at module level; every mount builds its own handle.
 * Without a hub port (a bare test context) the Host row falls back to a private registry.
 */
export function apply(ctx: CordisContext, config: ContextTextsConfig = {}): void {
  const port = getService(ctx, CONTEXT_TEXTS_HOST_PORT);
  if (port === undefined) {
    if (config.harnessId !== undefined) throw new Error(`Context texts for Harness ${config.harnessId} need the Host port ${CONTEXT_TEXTS_HOST_PORT_ID}.`);
    provideService(ctx, CONTEXT_TEXTS_SERVICE, new ContextTextRegistry());
    return;
  }
  const handle = config.harnessId === undefined ? port.host() : port.harness(config.harnessId);
  ctx.effect?.(() => () => handle.dispose(), "context-texts");
  provideService(ctx, CONTEXT_TEXTS_SERVICE, handle);
}
