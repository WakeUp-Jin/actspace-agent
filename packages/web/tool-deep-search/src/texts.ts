import type { ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";

export const DEEP_SEARCH_SYSTEM_PROMPT = "Search the web to answer the user's question, then reply with key points only: a short list of facts, numbers and dates. No introduction, no conclusion, no advice. If sources disagree, or you cannot find reliable information, say so plainly. Reply in the language of the question.";

export const TEXTS = [
  { id: "prompt/deep-search/system", text: DEEP_SEARCH_SYSTEM_PROMPT, variables: [], resident: false, owner: { kind: "builtin", pluginId: "actspace.deep-search" } },
] as const satisfies readonly ContextTextRegistration[];

/** Production uses the synchronous registry; defaults are only for standalone library callers. */
export function resolveText(id: string, variables: ContextTextVariables = {}, getText?: ContextTextGetter): string {
  if (getText) return getText(id, variables);
  const entry = TEXTS.find(entry => entry.id === id);
  if (!entry) throw new Error(`Unknown default context text: ${id}`);
  return entry.text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => Object.hasOwn(variables, key) ? String(variables[key]) : match);
}
