import type { RosterService, SpaceBoardService, SpaceService, SubscriptionService } from "@actspace/shared";

/**
 * Space V1 桌面端 IPC 用到的四个 Host 服务。运行中的 Host 取不到（没起来、对应插件没加载）时那一项是 `undefined`，
 * 调用方转成 `UNAVAILABLE`。`space` 是 Space 服务的实现类，接口多出来的方法这里用不到。
 */
export type SpaceIpcServices = {
  readonly roster?: RosterService;
  readonly space?: SpaceService;
  readonly board?: SpaceBoardService;
  readonly subscription?: SubscriptionService;
};
