import { serviceKey } from "@actspace/cordis-adapter";
import { HARNESS_EVOLUTION_SERVICE_ID, type HarnessEvolutionService } from "@actspace/shared";

export { HARNESS_EVOLUTION_SERVICE_ID };

/** 契约类型（`HarnessEvolutionService`、`EvolutionOverview`、`HarnessEvolutionSettings` 等）在 `@actspace/shared` 的 `harness-evolution.ts`；这里只建服务键。 */
export const HARNESS_EVOLUTION_SERVICE = serviceKey<HarnessEvolutionService>(HARNESS_EVOLUTION_SERVICE_ID);
