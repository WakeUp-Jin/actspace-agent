import type { ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";


export const TEXTS = [
  { id: "message/tool-output/truncation-note", text: "[Output truncated: {{what}} {{savedNote}}]", variables: ["what", "savedNote"], resident: false, owner: { kind: "builtin", pluginId: "actspace.tools.runtime" } },
  { id: "message/tool-output/truncated-by-window", text: "this tool returned {{totalChars}} characters and the context window has room for about {{windowChars}}. The first {{shownChars}} characters are shown.", variables: ["totalChars", "windowChars", "shownChars"], resident: false, owner: { kind: "builtin", pluginId: "actspace.tools.runtime" } },
  { id: "message/tool-output/truncated-by-bytes", text: "this tool returned {{totalBytes}} bytes, more than one result can hold. The first {{shownBytes}} bytes are shown.", variables: ["totalBytes", "shownBytes"], resident: false, owner: { kind: "builtin", pluginId: "actspace.tools.runtime" } },
  { id: "message/tool-output/saved", text: "The full output was saved as a file.", variables: [], resident: false, owner: { kind: "builtin", pluginId: "actspace.tools.runtime" } },
  { id: "message/tool-output/not-saved", text: "The full output could not be saved.", variables: [], resident: false, owner: { kind: "builtin", pluginId: "actspace.tools.runtime" } },
  { id: "message/tool-output/references-omitted", text: "[{{count}} file references are not listed here: together they do not fit in one result.]", variables: ["count"], resident: false, owner: { kind: "builtin", pluginId: "actspace.tools.runtime" } },
  { id: "message/tool-output/detail-omitted", text: "[Detail omitted: {{bytes}} bytes is over the size limit for one tool result.]", variables: ["bytes"], resident: false, owner: { kind: "builtin", pluginId: "actspace.tools.runtime" } },
] as const satisfies readonly ContextTextRegistration[];

/** Production uses the synchronous registry; defaults are only for standalone library callers. */
export function resolveText(id: string, variables: ContextTextVariables = {}, getText?: ContextTextGetter): string {
  if (getText) return getText(id, variables);
  const entry = TEXTS.find(entry => entry.id === id);
  if (!entry) throw new Error(`Unknown default context text: ${id}`);
  return entry.text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => Object.hasOwn(variables, key) ? String(variables[key]) : match);
}
