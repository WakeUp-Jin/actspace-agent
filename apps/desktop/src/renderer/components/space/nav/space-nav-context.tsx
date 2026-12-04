import { createContext, useContext } from "react";

/**
 * 去哪里：WorkbenchLayout 提供，Space 区和名册页共用，谁也不用知道外壳怎么切页面。
 * `openSpace(spaceId, agentId?)` 进某个 Space（带成员 id 时顺带开那个成员的标签）；`openRoster(agentId?)` 进名册（带 id 直接看详情）。
 */
export type SpaceNav = {
  readonly openSpace: (spaceId: string, agentId?: string) => void;
  readonly openRoster: (agentId?: string) => void;
  readonly openNewSpace: () => void;
};

const NOOP: SpaceNav = { openSpace: () => {}, openRoster: () => {}, openNewSpace: () => {} };

export const SpaceNavContext = createContext<SpaceNav>(NOOP);
export const useSpaceNav = (): SpaceNav => useContext(SpaceNavContext);
