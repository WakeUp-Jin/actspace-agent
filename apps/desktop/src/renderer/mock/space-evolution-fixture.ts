import type { EvolutionEditSummary, EvolutionHistoryEntry } from "@actspace/shared";
import { MOCK_EVOLUTION_EDITS, MOCK_EVOLUTION_HISTORY, MOCK_EVOLUTION_REVIEWS, mockHarnessEvolution } from "./harness-evolution-fixture";

/**
 * `?mock=space` 里「Harness 自进化」页的数据：在默认示例上给每条修改和历史记一个 Agent，让页面顶部的 Agent 筛选有东西可选
 * （和 Space demo 的名册对得上）：前端 Agent 1 条、文档整理 1 条、后端 Agent 在评估中，其余是底座（没有 `agentId`）。
 */
const EDIT_AGENTS: Readonly<Record<string, { readonly agentId: string; readonly agentName: string }>> = {
  "read-path-hint": { agentId: "agt_fe", agentName: "前端 Agent" },
  "web-search-legacy": { agentId: "agt_doc", agentName: "文档整理" },
  "todo-check": { agentId: "agt_be", agentName: "后端 Agent" },
};
const HISTORY_AGENTS: Readonly<Record<string, string>> = { "read-limit": "agt_fe", "drop-examples": "agt_doc" };

const edits: readonly EvolutionEditSummary[] = MOCK_EVOLUTION_EDITS.map((edit) => ({ ...edit, ...EDIT_AGENTS[edit.id] }));
const history: readonly EvolutionHistoryEntry[] = MOCK_EVOLUTION_HISTORY.map((entry) => {
  const agentId = HISTORY_AGENTS[entry.id];
  return agentId ? { ...entry, agentId } : entry;
});

/** 去掉 `harnessEvolution.` 前缀，给场景返回的 `MockHandlers.harnessEvolution` 用。 */
export function spaceEvolutionHandlers() {
  const flat = mockHarnessEvolution({ edits, history, reviews: MOCK_EVOLUTION_REVIEWS });
  return Object.fromEntries(Object.entries(flat).map(([key, handler]) => [key.replace(/^harnessEvolution\./, ""), handler]));
}
