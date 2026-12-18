import { serviceKey } from "@actspace/cordis-adapter";
import {
  EVALUATION_CREDENTIALS_HOST_PORT_ID,
  HARNESS_EVALUATION_SERVICE_ID,
  MODEL_CONNECTION_HOST_PORT_ID,
  type EvaluationCredentialsPort,
  type HarnessEvaluationService,
  type ModelConnectionPort,
} from "@actspace/shared";

export { EVALUATION_CREDENTIALS_HOST_PORT_ID, HARNESS_EVALUATION_SERVICE_ID, MODEL_CONNECTION_HOST_PORT_ID };

/** 契约类型（`HarnessEvaluationService`、`EvaluationOutcome`、`ModelConnectionPort` 等）在 `@actspace/shared` 的 `harness-evaluation.ts`；这里只建服务键。 */
export const HARNESS_EVALUATION_SERVICE = serviceKey<HarnessEvaluationService>(HARNESS_EVALUATION_SERVICE_ID);
/** Host 一侧的模型连接接口：桌面端和独立 Host 各提供一份，评估用它取默认模型的连接。 */
export const MODEL_CONNECTION_PORT = serviceKey<ModelConnectionPort>(MODEL_CONNECTION_HOST_PORT_ID);
/** Host 一侧保存评估登录信息的接口：云端（Modal、Daytona）的 Key 经它读写，评估插件不直接碰密钥文件。 */
export const EVALUATION_CREDENTIALS_PORT = serviceKey<EvaluationCredentialsPort>(EVALUATION_CREDENTIALS_HOST_PORT_ID);
