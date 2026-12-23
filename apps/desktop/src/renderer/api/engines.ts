import type { AgentEngine } from "@actspace/shared";
import { domainApi, getBridge } from "./bridge";
export type { EnginePathState } from "@actspace/shared/desktop-bridge";

export const enginePathsApi = domainApi("engines");

/** 本机引擎（Claude Code、Codex）能不能用：`reason` 是没找到时的一行原因。 */
export type EngineStatus = { readonly available: boolean; readonly reason?: string };
/** 引擎自己的一个模型：`id` 交给 CLI，`efforts` 是它支持的推理强度。 */
export type EngineModelOption = {
  readonly id: string;
  readonly label: string;
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
};

/** 本机有没有这个命令（主进程直接问驱动）。读不到不抛：`available: false`。 */
export async function detectEngine(engine: AgentEngine): Promise<EngineStatus> {
  return getBridge().engines.detect({ engine });
}

/** 引擎能用的模型和推理强度；读不到时是空列表。 */
export async function listEngineModels(engine: AgentEngine): Promise<readonly EngineModelOption[]> {
  return getBridge().engines.models({ engine });
}
