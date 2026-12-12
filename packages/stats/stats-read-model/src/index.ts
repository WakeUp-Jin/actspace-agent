export { manifest, STATS_READ_MODEL_PLUGIN_ID } from "./manifest.js";
export { apply, STATS_METHODS_VIEW, STATS_HOST_VIEW, STATS_SESSIONS_VIEW } from "./plugin.js";
export { UsageReadModelService } from "./usage-read-model.js";
export * from "./types.js";
/** 用量明细投影：只给测试和本包用。它带模块级缓存，别的包在源码里导入会让插件副本各自一份（见 check:plugin-identity）。 */
export { projectSessionUsageActivities } from "./usage-activities.js";
export type { IndexedUsageSource } from "./indexed-usage.js";
