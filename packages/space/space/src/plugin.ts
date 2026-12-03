import { provideService, requireService, type CordisContext } from "@actspace/cordis-adapter";
import { ROSTER_SERVICE } from "@actspace/roster";
import { SPACE_BOARD_SERVICE } from "@actspace/space-board";
import { SPACE_SERVICE } from "./service-keys.js";
import { createSpaceSkeleton } from "./service.js";

export const inject = Object.freeze(["space.roster","space.board"] as readonly string[]);

export function apply(ctx: CordisContext): void {
  // 名册和看板是这个服务的依赖：缺了就在装载时报错，不等到第一次调用。
  requireService(ctx, ROSTER_SERVICE, "Space plugin");
  requireService(ctx, SPACE_BOARD_SERVICE, "Space plugin");
  const service = createSpaceSkeleton();
  provideService(ctx, SPACE_SERVICE, service);
}
