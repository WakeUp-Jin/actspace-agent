import { BUILTIN_ENGINE_AGENT_IDS, hostIdOfServerAgent, type AgentEngine, type AgentEngineModel, type AgentRecord } from "@actspace/shared";
import type { EngineModelOption as EngineModelOptionView } from "../../../api/engines";
import type { SelectOption } from "../../ui/Select";

// 名册里两个固定的外部引擎 Agent（Claude Code、Codex）：id 固定，界面按 id 就能认出，不用等名册读回来。

export type EngineMeta = { readonly name: string; readonly command: string };
export const ENGINE_META: Readonly<Record<AgentEngine, EngineMeta>> = {
  "claude-code": { name: "Claude Code", command: "claude" },
  codex: { name: "Codex", command: "codex" },
};

/** 「默认」：不传，用 CLI 自己的设置。 */
export const ENGINE_DEFAULT_VALUE = "";
export const ENGINE_DEFAULT_LABEL = "默认";

const ENGINE_BY_ID: ReadonlyMap<string, AgentEngine> = new Map(
  (Object.entries(BUILTIN_ENGINE_AGENT_IDS) as [AgentEngine, string][]).map(([engine, id]) => [id, engine]),
);

export function engineOfAgentId(agentId: string | null | undefined): AgentEngine | undefined {
  return agentId ? ENGINE_BY_ID.get(agentId) : undefined;
}

/** 外部引擎 Agent 和服务器 Agent 的会话输入区一样收窄：没有模型入口、思考开关、上下文、侧边对话、统计胶囊和编辑重发（界面规范第 22、23 节）。 */
export function hasNarrowInput(agentId: string | null | undefined): boolean {
  return agentId ? ENGINE_BY_ID.has(agentId) || hostIdOfServerAgent(agentId) !== null : false;
}

export function engineOfAgent(agent: Pick<AgentRecord, "id" | "engine"> | null | undefined): AgentEngine | undefined {
  return agent ? agent.engine ?? engineOfAgentId(agent.id) : undefined;
}

/** 本机没找到命令时的悬停文字：优先用驱动给的原因，没有就写「本机没有找到 claude 命令」。 */
export function unavailableText(engine: AgentEngine, reason?: string): string {
  return reason?.trim() || `本机没有找到 ${ENGINE_META[engine].command} 命令`;
}

/** 卡片、成员头部里的模型文字：「opus · high」「opus」「默认」。 */
export function engineModelText(engineModel: AgentEngineModel | undefined): string {
  const model = engineModel?.model?.trim();
  const effort = engineModel?.effort?.trim();
  if (!model && !effort) return ENGINE_DEFAULT_LABEL;
  return [model || ENGINE_DEFAULT_LABEL, effort].filter(Boolean).join(" · ");
}

/** 引擎的模型选项（不含「默认」），来自主进程读到的列表。本机没装时是空的。 */
export function engineModelChoices(available: boolean, listed: readonly EngineModelOptionView[]): readonly EngineModelOptionView[] {
  return available ? listed : [];
}

export function modelOptionsOf(choices: readonly EngineModelOptionView[], current: string | undefined): SelectOption[] {
  const options: SelectOption[] = [{ value: ENGINE_DEFAULT_VALUE, label: ENGINE_DEFAULT_LABEL }];
  for (const choice of choices) options.push({ value: choice.id, label: choice.label });
  // 已存的模型不在列表里（账号变了、读不到列表）：补一项，免得下拉看起来像改过。
  if (current && !options.some((option) => option.value === current)) options.push({ value: current, label: current });
  return options;
}

/** 推理强度选项：取所选模型自己支持的几档，没选模型时取列表第一个模型的。 */
export function effortOptionsOf(choices: readonly EngineModelOptionView[], model: string | undefined, current: string | undefined): SelectOption[] {
  const options: SelectOption[] = [{ value: ENGINE_DEFAULT_VALUE, label: ENGINE_DEFAULT_LABEL }];
  const source = choices.find((choice) => choice.id === model) ?? (model ? undefined : choices[0]);
  for (const effort of source?.efforts ?? []) options.push({ value: effort, label: effort });
  if (current && !options.some((option) => option.value === current)) options.push({ value: current, label: current });
  return options;
}

/** 改了模型之后，旧的推理强度这个模型不支持就清掉。返回要存的 `engineModel`；两项都空时是空对象（全部走默认）。 */
export function nextEngineModel(
  choices: readonly EngineModelOptionView[],
  previous: AgentEngineModel | undefined,
  change: { readonly model: string } | { readonly effort: string },
): AgentEngineModel {
  let model = previous?.model;
  let effort = previous?.effort;
  if ("model" in change) {
    model = change.model || undefined;
    const supported = effortOptionsOf(choices, model, undefined).some((option) => option.value === effort);
    if (!supported) effort = undefined;
  } else {
    effort = change.effort || undefined;
  }
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}
