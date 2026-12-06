import type { SpaceUsageStats } from "@actspace/shared";

/** 统计库里「按 Space 查用量」这一个能力；`StatsReadModelService` 满足它。拼 `SpaceStats` 的纯函数是共享包的 `assembleSpaceStats`。 */
export type SpaceUsageSource = { getSpaceUsage(spaceId: string): Promise<SpaceUsageStats> };
