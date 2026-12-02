import type { ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";


export const TEXTS = [
  { id: "message/tool-batch/not-visible", text: "Tool batch rejected: {{toolName}} is not visible in this Agent scope. No tools in this batch were executed.", variables: ["toolName"], resident: false, owner: { kind: "builtin", pluginId: "actspace.core.agent-loop" } },
  { id: "message/tool-batch/unloaded", text: "Tool batch rejected: {{toolName}} was unloaded after this step's tool list was sent (its plugin was changed or removed while the step ran). No tools in this batch were executed. Use the tools listed in the next request.", variables: ["toolName"], resident: false, owner: { kind: "builtin", pluginId: "actspace.core.agent-loop" } },
  { id: "message/supplement/execution-budget", text: "Execution budget reached. No more tools are available. Summarize verified findings, unresolved questions and blockers for {{recipient}} now. Do not claim unperformed work is complete.", variables: ["recipient"], resident: false, owner: { kind: "builtin", pluginId: "actspace.core.agent-loop" } },
] as const satisfies readonly ContextTextRegistration[];

/** Production uses the synchronous registry; defaults are only for standalone library callers. */
export function resolveText(id: string, variables: ContextTextVariables = {}, getText?: ContextTextGetter): string {
  if (getText) return getText(id, variables);
  const entry = TEXTS.find(entry => entry.id === id);
  if (!entry) throw new Error(`Unknown default context text: ${id}`);
  return entry.text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => Object.hasOwn(variables, key) ? String(variables[key]) : match);
}
