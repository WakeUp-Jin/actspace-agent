import type { ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";


export const TEXTS = [
  { id: "message/tool-result/shell-background-started", text: "You will be notified automatically when it finishes. Use task_output to inspect output or task_stop to stop it. Do not poll with sleep loops or repeated task_output. Prefer waiting for it before starting another heavy command (tests, builds, type checks): running them at the same time makes each one slower and can exhaust memory. Other work can continue.", variables: [], resident: false, owner: { kind: "builtin", pluginId: "actspace.shell-tools" } },
] as const satisfies readonly ContextTextRegistration[];

/** Production uses the synchronous registry; defaults are only for standalone library callers. */
export function resolveText(id: string, variables: ContextTextVariables = {}, getText?: ContextTextGetter): string {
  if (getText) return getText(id, variables);
  const entry = TEXTS.find(entry => entry.id === id);
  if (!entry) throw new Error(`Unknown default context text: ${id}`);
  return entry.text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => Object.hasOwn(variables, key) ? String(variables[key]) : match);
}
