import { provideService, type CordisContext } from "@actspace/cordis-adapter";
import { SPACE_BOARD_SERVICE } from "./service-keys.js";
import { createBoardSkeleton } from "./service.js";

export const inject = Object.freeze([] as readonly string[]);

export function apply(ctx: CordisContext): void {
  const service = createBoardSkeleton();
  provideService(ctx, SPACE_BOARD_SERVICE, service);
}
