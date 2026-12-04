import type { ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";


export const TEXTS = [
  { id: "message/harness-engineer/first-task", text: "这是 Harness 工程师的一次运行（运行编号 {{runId}}，{{triggerLabel}}）。\n\n运行目录：{{runDir}}\n运行概览：{{overviewPath}}\n\n这次的输入：\n{{sources}}\n\n先读运行概览和每个输入的概览，再按系统提示词里的流程做。", variables: ["runId", "triggerLabel", "runDir", "overviewPath", "sources"], resident: false, owner: { kind: "builtin", pluginId: "actspace.harness-engineer" } },
  { id: "message/harness-engineer/agent-task", text: "这一次只改进 Agent「{{agentName}}」（{{agentId}}）：上面的会话清单和改进历史都只属于它，提议也只改它自己的配置；别的 Agent 和官方底座不在这次的范围里。", variables: ["agentName", "agentId"], resident: false, owner: { kind: "builtin", pluginId: "actspace.harness-engineer" } },
] as const satisfies readonly ContextTextRegistration[];

/** Production uses the synchronous registry; defaults are only for standalone library callers. */
export function resolveText(id: string, variables: ContextTextVariables = {}, getText?: ContextTextGetter): string {
  if (getText) return getText(id, variables);
  const entry = TEXTS.find(entry => entry.id === id);
  if (!entry) throw new Error(`Unknown default context text: ${id}`);
  return entry.text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => Object.hasOwn(variables, key) ? String(variables[key]) : match);
}
