import { provideService, type CordisContext } from "@actspace/cordis-adapter";
import { ContextTextRegistry } from "./registry.js";
import { CONTEXT_TEXTS_SERVICE } from "./types.js";

export function apply(ctx: CordisContext): void {
  provideService(ctx, CONTEXT_TEXTS_SERVICE, new ContextTextRegistry());
}
