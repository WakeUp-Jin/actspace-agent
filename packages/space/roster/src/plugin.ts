import { provideService, type CordisContext } from "@actspace/cordis-adapter";
import { ROSTER_SERVICE } from "./service-keys.js";
import { createRosterSkeleton } from "./service.js";

export const inject = Object.freeze([] as readonly string[]);

export function apply(ctx: CordisContext): void {
  const service = createRosterSkeleton();
  provideService(ctx, ROSTER_SERVICE, service);
}
