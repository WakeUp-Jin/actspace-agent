import type { ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";


export const TEXTS = [
  { id: "message/tool-result/list-directory-truncated", text: "[Showing first {{shown}} of {{total}} entries (stopped at the {{limit}}). Use glob with a pattern, or list a subdirectory, to see the rest.]", variables: ["shown", "total", "limit"], resident: false, owner: { kind: "builtin", pluginId: "actspace.filesystem-read" } },
] as const satisfies readonly ContextTextRegistration[];

/** Production uses the synchronous registry; defaults are only for standalone library callers. */
export function resolveText(id: string, variables: ContextTextVariables = {}, getText?: ContextTextGetter): string {
  if (getText) return getText(id, variables);
  const entry = TEXTS.find(entry => entry.id === id);
  if (!entry) throw new Error(`Unknown default context text: ${id}`);
  return entry.text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => Object.hasOwn(variables, key) ? String(variables[key]) : match);
}
