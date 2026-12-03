/**
 * Space V1 的服务 id（全局服务，`loaders: host`）。服务键（`serviceKey`）由提供服务的包建，视图（`serviceView`）由取用方建：
 * shared 不依赖 cordis-adapter，只给 id 和接口类型。会话侧插件 `tool-space` 取这些服务用视图，对照行在 `@actspace/runtime` 的 `service-views.ts`。
 */
export const ROSTER_SERVICE_ID = "space.roster" as const;
export const SPACE_SERVICE_ID = "space.service" as const;
export const SPACE_BOARD_SERVICE_ID = "space.board" as const;
export const SUBSCRIPTION_SERVICE_ID = "im.subscription" as const;
/** 会话侧「Space 插件」自己提供的服务。 */
export const TOOL_SPACE_SERVICE_ID = "tools.space" as const;

export const SPACE_SERVICE_IDS = Object.freeze({
  roster: ROSTER_SERVICE_ID,
  space: SPACE_SERVICE_ID,
  board: SPACE_BOARD_SERVICE_ID,
  subscription: SUBSCRIPTION_SERVICE_ID,
  toolSpace: TOOL_SPACE_SERVICE_ID,
} as const);
