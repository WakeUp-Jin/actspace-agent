import type { ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";


export const TEXTS = [
  { id: "message/supplement/background-tasks", text: "Background tasks still running (this list supersedes earlier lists; completion notifications supersede it):\n{{lines}}\nDo not start duplicates. You are notified when each one finishes; task_stop stops one.", variables: ["lines"], resident: false, owner: { kind: "builtin", pluginId: "actspace.context-background-tasks" } },
  { id: "message/supplement/background-tasks-empty", text: "No background tasks are running.", variables: [], resident: false, owner: { kind: "builtin", pluginId: "actspace.context-background-tasks" } },
] as const satisfies readonly ContextTextRegistration[];

/** Production uses the synchronous registry; defaults are only for standalone library callers. */
export function resolveText(id: string, variables: ContextTextVariables = {}, getText?: ContextTextGetter): string {
  if (getText) return getText(id, variables);
  const entry = TEXTS.find(entry => entry.id === id);
  if (!entry) throw new Error(`Unknown default context text: ${id}`);
  return entry.text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => Object.hasOwn(variables, key) ? String(variables[key]) : match);
}
