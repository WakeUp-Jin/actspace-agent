import { provideService, requireService, serviceKey, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { type ContextTextsService } from "@actspace/shared";
import { COMMAND_MANUAL_TEXT_ID, startLocalEntrance, type LocalEntranceService } from "./service.js";
export const LOCAL_ENTRANCE_SERVICE = serviceKey<LocalEntranceService>("local.entrance");
export const inject = Object.freeze(["actspace.host.session", "context.texts"]);
export async function apply(ctx: CordisContext): Promise<void> {
  const host = requireService(ctx, serviceView<{ dataRoot: string }>("actspace.host.session"), "Local entrance");
  const texts = requireService(ctx, serviceKey<ContextTextsService>("context.texts"), "Local entrance");
  const entrance = await startLocalEntrance({ dataRoot: host.dataRoot, skill: () => texts.get(COMMAND_MANUAL_TEXT_ID), onError: error => console.error("[local-entrance]", error) });
  if (!ctx.effect) { await entrance.close(); throw new Error("Local entrance requires effect."); }
  ctx.effect(() => () => entrance.close(), "local-entrance");
  provideService(ctx, LOCAL_ENTRANCE_SERVICE, entrance);
}
