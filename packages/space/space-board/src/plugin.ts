import {
  ACTSPACE_SERVICE_IDS,
  provideService,
  requireService,
  serviceKey,
  serviceView,
  type CordisContext,
} from "@actspace/cordis-adapter";
import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { SPACE_BOARD_SERVICE } from "./service-keys.js";
import { createBoardService } from "./service.js";
import { TEXTS } from "./texts.js";

/** 看板只要主目录：文件在 `spaces/<spaceId>/board.jsonl`。对照行在 `@actspace/runtime` 的 `service-views.ts`。 */
export const SPACE_BOARD_HOST_VIEW = serviceView<{ readonly dataRoot: string }>(ACTSPACE_SERVICE_IDS.hostSession);

export const inject = Object.freeze(["actspace.host.session", "context.texts"] as readonly string[]);

export function apply(ctx: CordisContext): void {
  const host = requireService(ctx, SPACE_BOARD_HOST_VIEW, "Space board plugin");
  const texts = requireService(ctx, serviceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), "Space board plugin");
  for (const entry of TEXTS) ctx.effect?.(() => texts.register(entry), "space-board.text");
  const service = createBoardService({
    dataRoot: host.dataRoot,
    getText: (id, variables) => texts.get(id, variables),
    onError: (error) => ctx.logger?.error("Space board observer failed", error),
  });
  ctx.effect?.(() => () => service.dispose(), "space-board");
  provideService(ctx, SPACE_BOARD_SERVICE, service);
}
