import {
  ACTSPACE_SERVICE_IDS,
  provideService,
  requireService,
  serviceView,
  type CordisContext,
} from "@actspace/cordis-adapter";
import { SPACE_BOARD_SERVICE } from "./service-keys.js";
import { createBoardService } from "./service.js";

/** 看板只要主目录：文件在 `spaces/<spaceId>/board.jsonl`。对照行在 `@actspace/runtime` 的 `service-views.ts`。 */
export const SPACE_BOARD_HOST_VIEW = serviceView<{ readonly dataRoot: string }>(ACTSPACE_SERVICE_IDS.hostSession);

export const inject = Object.freeze(["actspace.host.session"] as readonly string[]);

export function apply(ctx: CordisContext): void {
  const host = requireService(ctx, SPACE_BOARD_HOST_VIEW, "Space board plugin");
  const service = createBoardService({
    dataRoot: host.dataRoot,
    onError: (error) => ctx.logger?.error("Space board observer failed", error),
  });
  ctx.effect?.(() => () => service.dispose(), "space-board");
  provideService(ctx, SPACE_BOARD_SERVICE, service);
}
