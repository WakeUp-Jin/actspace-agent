import { createContext, useContext } from "react";

/**
 * 去哪里：WorkbenchLayout 提供，Space 区和名册页共用，谁也不用知道外壳怎么切页面。
 * `openSpace(spaceId, agentId?)` 进某个 Space（带成员 id 时顺带开那个成员的标签）；`openRoster(agentId?)` 进名册（带 id 直接看详情）；
 * `openChannelSettings(entry?)` 打开全局设置的「渠道」页（V1-07）：带 `channelId` 直接进那个渠道的编辑页，带 `spaceId` 是新接入时默认选的 Space。
 */
export type ChannelEntry = { readonly channelId?: string; readonly spaceId?: string };

export type SpaceNav = {
  readonly openSpace: (spaceId: string, agentId?: string) => void;
  readonly openRoster: (agentId?: string) => void;
  readonly openNewSpace: () => void;
  readonly openChannelSettings: (entry?: ChannelEntry) => void;
};

const NOOP: SpaceNav = { openSpace: () => {}, openRoster: () => {}, openNewSpace: () => {}, openChannelSettings: () => {} };

export const SpaceNavContext = createContext<SpaceNav>(NOOP);
export const useSpaceNav = (): SpaceNav => useContext(SpaceNavContext);
