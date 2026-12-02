import type { ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";


export const TEXTS = [
  { id: "message/supplement/navigation", text: "Current active context files (this list supersedes earlier navigation lists):\n{{activeList}}", variables: ["activeList"], resident: false, owner: { kind: "builtin", pluginId: "actspace.context-disclosure" } },
  { id: "message/supplement/navigation-sleeping", text: "Sleeping references index: {{indexPath}}. Read it to discover other files.", variables: ["indexPath"], resident: false, owner: { kind: "builtin", pluginId: "actspace.context-disclosure" } },
  { id: "message/supplement/sleeping-index-file", text: "# Sleeping context references\n\nRead a specific file when needed. Reading does not immediately change active membership.\n\n{{lines}}\n", variables: ["lines"], resident: false, owner: { kind: "builtin", pluginId: "actspace.context-disclosure" } },
  { id: "message/supplement/reference-description", text: " \u2014 {{description}}", variables: ["description"], resident: false, owner: { kind: "builtin", pluginId: "actspace.context-disclosure" } },
  { id: "message/supplement/reference-history", text: " (Session {{sessionId}}; event seq: {{seqs}}; seq is not a line number)", variables: ["sessionId", "seqs"], resident: false, owner: { kind: "builtin", pluginId: "actspace.context-disclosure" } },
] as const satisfies readonly ContextTextRegistration[];

/** Production uses the synchronous registry; defaults are only for standalone library callers. */
export function resolveText(id: string, variables: ContextTextVariables = {}, getText?: ContextTextGetter): string {
  if (getText) return getText(id, variables);
  const entry = TEXTS.find(entry => entry.id === id);
  if (!entry) throw new Error(`Unknown default context text: ${id}`);
  return entry.text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => Object.hasOwn(variables, key) ? String(variables[key]) : match);
}
