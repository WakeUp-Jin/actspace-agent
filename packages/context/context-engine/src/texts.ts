import type { ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";

import { FILE_REFERENCE_MODEL_NOTE } from "@actspace/shared";

export const TEXTS = [
  { id: "message/conversion/user-image-path", text: "Attached image {{name}} (artifactId={{artifactId}}). Original file for scripts: {{path}}. Do not modify the original. Save edits separately.", variables: ["name", "artifactId", "path"], resident: false, owner: { kind: "builtin", pluginId: "actspace.context" } },
  { id: "message/conversion/user-image-unavailable", text: "Attached image {{name}} is unavailable. Ask the user to attach it again. Do not search host directories.", variables: ["name"], resident: false, owner: { kind: "builtin", pluginId: "actspace.context" } },
  { id: "message/conversion/tool-image-unavailable", text: "The recorded image is unavailable. Do not infer its contents or repeat the action.", variables: [], resident: false, owner: { kind: "builtin", pluginId: "actspace.context" } },
  { id: "message/conversion/artifact-file-path", text: "Full output file: {{path}}. Use read_file with path and offset/limit, or grep with path and pattern. Do not rerun the command just to recover its output.", variables: ["path"], resident: false, owner: { kind: "builtin", pluginId: "actspace.context" } },
  { id: "message/conversion/artifact-file-unavailable", text: "Full output file is unavailable; retained output is partial.", variables: [], resident: false, owner: { kind: "builtin", pluginId: "actspace.context" } },
  { id: "message/conversion/tool-result-missing", text: "No result was recorded for this tool call. Its outcome is unknown; do not assume it executed or succeeded.", variables: [], resident: false, owner: { kind: "builtin", pluginId: "actspace.context" } },
  { id: "message/conversion/artifact-reference", text: "{{label}} ({{mediaType}}, artifactId={{artifactId}}). {{pathNote}}", variables: ["label", "mediaType", "artifactId", "pathNote"], resident: false, owner: { kind: "builtin", pluginId: "actspace.context" } },
  { id: "message/conversion/artifact-reference-unavailable", text: "File reference only; this Host cannot resolve its read path.", variables: [], resident: false, owner: { kind: "builtin", pluginId: "actspace.context" } },
  { id: "message/conversion/file-reference-note", text: FILE_REFERENCE_MODEL_NOTE, variables: [], resident: false, owner: { kind: "builtin", pluginId: "actspace.context" } },
] as const satisfies readonly ContextTextRegistration[];

/** Production uses the synchronous registry; defaults are only for standalone library callers. */
export function resolveText(id: string, variables: ContextTextVariables = {}, getText?: ContextTextGetter): string {
  if (getText) return getText(id, variables);
  const entry = TEXTS.find(entry => entry.id === id);
  if (!entry) throw new Error(`Unknown default context text: ${id}`);
  return entry.text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => Object.hasOwn(variables, key) ? String(variables[key]) : match);
}
