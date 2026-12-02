import type { ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";


export const TEXTS = [
  { id: "message/tool-result/document-unsupported", text: "read_document only reads PDF, Word (.doc, .docx) and PowerPoint (.ppt, .pptx) files. Use read_file for text and code, a script for spreadsheets, inspect_image for images.", variables: [], resident: false, owner: { kind: "builtin", pluginId: "actspace.document" } },
] as const satisfies readonly ContextTextRegistration[];

/** Production uses the synchronous registry; defaults are only for standalone library callers. */
export function resolveText(id: string, variables: ContextTextVariables = {}, getText?: ContextTextGetter): string {
  if (getText) return getText(id, variables);
  const entry = TEXTS.find(entry => entry.id === id);
  if (!entry) throw new Error(`Unknown default context text: ${id}`);
  return entry.text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => Object.hasOwn(variables, key) ? String(variables[key]) : match);
}
