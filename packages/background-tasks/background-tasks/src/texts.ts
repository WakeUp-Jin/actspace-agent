import type { ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";


export const TEXTS = [
  { id: "message/background-task/no-closing-message", text: "(no closing message)", variables: [], resident: false, owner: { kind: "builtin", pluginId: "actspace.agent-runtime" } },
  { id: "message/background-task/lost-agent", text: "Subagent {{taskId}} ({{description}}) was interrupted because the app exited. Its transcript shows how far it got; start a new subagent if the work still needs doing.", variables: ["taskId", "description"], resident: false, owner: { kind: "builtin", pluginId: "actspace.agent-runtime" } },
  { id: "message/background-task/lost-command", text: "Lost contact with background {{kind}} task \"{{description}}\" because the app exited. Do not assume it finished. Check its side effects before relying on it; run it again if needed.", variables: ["kind", "description"], resident: false, owner: { kind: "builtin", pluginId: "actspace.agent-runtime" } },
  { id: "message/background-task/user-stopped-agent", text: "The user stopped subagent {{taskId}} ({{description}}) from the app.", variables: ["taskId", "description"], resident: false, owner: { kind: "builtin", pluginId: "actspace.agent-runtime" } },
  { id: "message/background-task/user-stopped-command", text: "The user stopped background {{kind}} task \"{{description}}\" from the app.", variables: ["kind", "description"], resident: false, owner: { kind: "builtin", pluginId: "actspace.agent-runtime" } },
] as const satisfies readonly ContextTextRegistration[];

/** Production uses the synchronous registry; defaults are only for standalone library callers. */
export function resolveText(id: string, variables: ContextTextVariables = {}, getText?: ContextTextGetter): string {
  if (getText) return getText(id, variables);
  const entry = TEXTS.find(entry => entry.id === id);
  if (!entry) throw new Error(`Unknown default context text: ${id}`);
  return entry.text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => Object.hasOwn(variables, key) ? String(variables[key]) : match);
}
