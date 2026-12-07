import { ACTSPACE_SERVICE_IDS, provideService, requireService, serviceKey, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { type ContextTextsService } from "@actspace/shared";
import { COMMAND_MANUAL_TEXT_ID, entranceAddress, startLocalEntrance, unavailableLocalEntrance, type LocalEntranceService } from "./service.js";
export const LOCAL_ENTRANCE_SERVICE = serviceKey<LocalEntranceService>("local.entrance");
/** 只用 Host 的数据根目录；真实服务是否满足由 `@actspace/runtime` 的 `service-views.ts` 核对。 */
export const LOCAL_ENTRANCE_HOST_VIEW = serviceView<{ readonly dataRoot: string; readonly ephemeral?: boolean }>(ACTSPACE_SERVICE_IDS.hostSession);
export const inject = Object.freeze(["actspace.host.session", "context.texts"]);
export async function apply(ctx: CordisContext): Promise<void> {
  const host = requireService(ctx, LOCAL_ENTRANCE_HOST_VIEW, "Local entrance");
  const texts = requireService(ctx, serviceKey<ContextTextsService>("context.texts"), "Local entrance");
  const onError = (error: unknown) => console.error("[local-entrance]", error);
  // 不持久化的运行（没有 `--persist` 的命令行）不开入口：不建 `run/` 目录；没人在听，`actspace` 命令连不上（退出码 3）。
  // 入口只是附加能力：起不来（路径、权限、目录不可写）时也一样，记日志，服务照常存在，Host 其余部分照常加载。
  const entrance = host.ephemeral === true
    ? unavailableLocalEntrance({ address: entranceAddress(host.dataRoot) })
    : await startLocalEntrance({ dataRoot: host.dataRoot, skill: () => texts.get(COMMAND_MANUAL_TEXT_ID), onError }).catch(error => {
      onError(new Error(`本机入口没能启动，actspace 命令暂不可用：${error instanceof Error ? error.message : String(error)}`));
      return unavailableLocalEntrance({ address: entranceAddress(host.dataRoot) });
    });
  if (!ctx.effect) { await entrance.close(); throw new Error("Local entrance requires effect."); }
  ctx.effect(() => () => entrance.close(), "local-entrance");
  provideService(ctx, LOCAL_ENTRANCE_SERVICE, entrance);
}
