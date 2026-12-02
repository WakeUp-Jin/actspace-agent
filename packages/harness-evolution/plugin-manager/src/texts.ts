import type { ContextTextGetter, ContextTextsService } from "@actspace/shared";

/** Submit/restart templates must retain 修改名：; approval cards match it to taskId. */
export const PLUGIN_EDIT_TEXTS = [
  ["start", "{{headline}}\nworktree：{{worktree}}\n基于提交：{{baseCommit}}\n状态：{{status}}{{details}}\n\n下一步：{{nextStep}}", ["headline", "worktree", "baseCommit", "status", "details", "nextStep"]],
  ["submit", "修改名：{{name}}\napplication: {{application}}{{details}}\n\n下一步：{{nextStep}}", ["name", "application", "details", "nextStep"]],
  ["discard", "已放弃修改 {{name}}。\n内容存在归档引用 {{archiveRef}}（提交 {{commit}}），harness_inspect 的 history 里能查到。", ["name", "archiveRef", "commit"]],
  ["evaluation-worse", "修改 {{edit}}（{{purpose}}）评估变差，已退回编辑中，没有进入待审核。\n{{report}}\n下一步：读结果目录里变差的题，改 worktree 里的代码后再用 plugin_edit_submit 提交；这个改法不对的话，用 plugin_edit_discard 放弃。", ["edit", "purpose", "report"]],
  ["applied", "修改 {{edit}} 已经生效，并合并进 main（提交 {{commit}}）。", ["edit", "commit"]],
  ["load-failed", "修改 {{edit}} 没能加载，已经换回旧版本。错误：{{message}}。worktree 还在，按错误改了再提交；详情用 harness_inspect 查 edits。{{details}}", ["edit", "message", "details"]],
  ["merge-failed", "修改 {{edit}} 加载成功，但合并进 main 失败：{{message}}。{{recovery}}。按 harness_inspect 的 edits 里的错误处理后重新提交。", ["edit", "message", "recovery"]],
] as const;

const TOOL_RESULTS = new Set(["start", "submit", "discard"]);
export function registerPluginEditTexts(texts: ContextTextsService): () => void { return registerTexts(texts, true); }
/** Host notices outlive the editable plugin-manager behavior. */
export function registerPluginEditNoticeTexts(texts: ContextTextsService): () => void { return registerTexts(texts, false); }
function registerTexts(texts: ContextTextsService, tools: boolean): () => void {
  const stops = PLUGIN_EDIT_TEXTS.filter(([name]) => TOOL_RESULTS.has(name) === tools).map(([name, text, variables]) => texts.register({ id: `message/plugin-edit/${name}`, text, variables, resident: false, owner: { kind: "builtin", pluginId: "actspace.plugin-manager" } }));
  return () => { for (const stop of stops.reverse()) stop(); };
}

/** Optional getter is for offline libraries/tests only; production passes the required registry. */
export function pluginEditText(name: typeof PLUGIN_EDIT_TEXTS[number][0], variables: import("@actspace/shared").ContextTextVariables, getText?: ContextTextGetter): string {
  const id = `message/plugin-edit/${name}`;
  if (getText) return getText(id, variables);
  return PLUGIN_EDIT_TEXTS.find(row => row[0] === name)![1].replace(/\{\{([^{}]+)\}\}/g, (_match, key: string) => String(variables[key]));
}
