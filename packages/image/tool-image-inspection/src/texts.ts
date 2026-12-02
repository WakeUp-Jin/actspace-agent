import type { ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";

export const IMAGE_INSPECTION_SYSTEM = "Inspect the supplied image. Answer only the user's specific visual question. Report uncertainty and never invent unreadable text.";

export const TEXTS = [
  { id: "prompt/image-inspection/system", text: IMAGE_INSPECTION_SYSTEM, variables: [], resident: false, owner: { kind: "builtin", pluginId: "actspace.image-inspection" } },
] as const satisfies readonly ContextTextRegistration[];

/** Production uses the synchronous registry; defaults are only for standalone library callers. */
export function resolveText(id: string, variables: ContextTextVariables = {}, getText?: ContextTextGetter): string {
  if (getText) return getText(id, variables);
  const entry = TEXTS.find(entry => entry.id === id);
  if (!entry) throw new Error(`Unknown default context text: ${id}`);
  return entry.text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => Object.hasOwn(variables, key) ? String(variables[key]) : match);
}
