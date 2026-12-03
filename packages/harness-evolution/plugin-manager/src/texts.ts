import { SHARED_PACKAGE_TEXTS } from "@actspace/harness-repo";
import type { ContextTextGetter, ContextTextsService } from "@actspace/shared";

/** `plugin_edit_*` in a coordinator Session. */
export const COORDINATOR_NO_EVOLUTION = "协调 Agent 第一版不自进化。要改某个 Worker Agent 的行为，请让用户在那个 Agent 自己的会话里提出。";

/** Submit/restart templates must retain 修改名：; approval cards match it to taskId. */
export const PLUGIN_EDIT_TEXTS = [
  ["start", "{{headline}}\nworktree：{{worktree}}\n基于提交：{{baseCommit}}\n状态：{{status}}{{details}}\n\n下一步：{{nextStep}}", ["headline", "worktree", "baseCommit", "status", "details", "nextStep"]],
  ["submit", "修改名：{{name}}\napplication: {{application}}{{details}}\n\n下一步：{{nextStep}}", ["name", "application", "details", "nextStep"]],
  ["discard", "已放弃修改 {{name}}。\n内容存在归档引用 {{archiveRef}}（提交 {{commit}}），harness_inspect 的 history 里能查到。", ["name", "archiveRef", "commit"]],
  ["evaluation-worse", "修改 {{edit}}（{{purpose}}）评估变差，已退回编辑中，没有进入待审核。\n{{report}}\n下一步：读结果目录里变差的题，改 worktree 里的代码后再用 plugin_edit_submit 提交；这个改法不对的话，用 plugin_edit_discard 放弃。", ["edit", "purpose", "report"]],
  ["applied", "修改 {{edit}} 已经生效，并合并进 main（提交 {{commit}}）。", ["edit", "commit"]],
  ["load-failed", "修改 {{edit}} 没能加载，已经换回旧版本。错误：{{message}}。worktree 还在，按错误改了再提交；详情用 harness_inspect 查 edits。{{details}}", ["edit", "message", "details"]],
  ["merge-failed", "修改 {{edit}} 加载成功，但合并进 main 失败：{{message}}。{{recovery}}。按 harness_inspect 的 edits 里的错误处理后重新提交。", ["edit", "message", "recovery"]],
  // Host 一侧在改动前就拒绝的情况：给模型看的说明。
  ["coordinator-no-evolution", COORDINATOR_NO_EVOLUTION, []],
  ["host-entry-message", "这次修改动了 Host 一侧的条目（{{entries}}）。", ["entries"]],
  ["host-entry-judgement", "Host 一侧的条目整个应用只有一份，每个 Agent 的自进化只能改它自己的 harness。", []],
  ["host-entry-next-step", "去掉对 Host 条目的替换、停用和配置，把需要的行为做成 harness 里新插入的插件。", []],
  ["host-patch-message", "\"{{target}}\" 在每套 harness 里都有一份，Host 一侧那一份只服务 Host 自己的代码，改它不会改变任何 harness 的行为。", ["target"]],
  ["host-patch-judgement", "Host 一侧只能改只在 Host 才有的条目。", []],
  ["host-patch-next-step", "改成在 harness 里装副本：不要在 patch.yml 里替换、停用或改 {{target}} 的配置，把需要不同的行为做成 harness 里新插入的插件。", ["target"]],
  // 批准后长出新 Agent 时的结果说明。
  ["agent-roster-missing", "这次修改要长出一个新 Agent，但名册没有接上，不能创建。", []],
  ["agent-roster-missing-next-step", "放弃这次修改，或者等名册可用以后再提交。", []],
  ["agent-create-failed", "创建 Agent 失败：{{error}}", ["error"]],
  ["agent-create-failed-next-step", "没有任何东西被改动。稍后再提交，或者放弃这次修改。", []],
  ["agent-created", "已批准：新 Agent 已经创建，这个会话从下一轮起由它接手，用新的 harness。", []],
  ["agent-updated", "已批准：这个 Agent 的下一轮开始用新的插件。", []],
  ...SHARED_PACKAGE_TEXTS,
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
export type PluginEditTextName = typeof PLUGIN_EDIT_TEXTS[number][0];
export function pluginEditText(name: PluginEditTextName, variables: import("@actspace/shared").ContextTextVariables, getText?: ContextTextGetter): string {
  const id = `message/plugin-edit/${name}`;
  if (getText) return getText(id, variables);
  return PLUGIN_EDIT_TEXTS.find(row => row[0] === name)![1].replace(/\{\{([^{}]+)\}\}/g, (_match, key: string) => String(variables[key]));
}
