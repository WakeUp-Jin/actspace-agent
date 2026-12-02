import { serviceKey } from "@actspace/cordis-adapter";
import {
  HARNESS_EVALUATION_SERVICE_ID,
  MODEL_CONNECTION_HOST_PORT_ID,
  type HarnessEvaluationService,
  type ModelConnectionPort,
} from "@actspace/shared";

export { HARNESS_EVALUATION_SERVICE_ID, MODEL_CONNECTION_HOST_PORT_ID };

/** 契约类型（`HarnessEvaluationService`、`EvaluationOutcome`、`ModelConnectionPort` 等）在 `@actspace/shared` 的 `harness-evaluation.ts`；这里只建服务键。 */
export const HARNESS_EVALUATION_SERVICE = serviceKey<HarnessEvaluationService>(HARNESS_EVALUATION_SERVICE_ID);
/** Host 一侧的模型连接接口：桌面端和独立 Host 各提供一份，评估用它取默认模型的连接。 */
export const MODEL_CONNECTION_PORT = serviceKey<ModelConnectionPort>(MODEL_CONNECTION_HOST_PORT_ID);
