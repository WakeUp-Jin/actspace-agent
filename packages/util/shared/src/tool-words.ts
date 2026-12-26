/**
 * 消息流工具行的中文用词（front-中间消息区规范.md「工具行用词」）。桌面端、侧边对话、子 Agent 面板和手机端共用。
 * 行上的字由预览的结构化字段生成；这里只管动词、终态写法和几种固定拼法。
 */

/** 模型还没有首个输出时的等待提示。 */
export const MODEL_WAIT_TEXT = "正在运行";

/** 本轮被用户停止时的状态行。 */
export const RUN_STOPPED_TEXT = "已停止";

/** 工具名到动词。没有中文名的工具保留原名（这里查不到）。 */
export const TOOL_VERBS: Readonly<Record<string, string>> = Object.freeze({
  read_file: "读取",
  read_document: "读取",
  glob: "查找",
  grep: "搜索",
  list_directory: "列出",
  edit_file: "编辑",
  write_file: "写入",
  delete_file: "删除",
  bash: "运行",
  pwsh: "运行",
  web_search: "搜索网页",
  web_fetch: "打开网页",
  deep_search: "深度搜索",
  inspect_image: "查看图片",
  generate_image: "生成图片",
  task_list: "查看后台任务",
  task_output: "查看后台输出",
  task_stop: "停止后台任务",
});

/** 「失败」「已拒绝」「已停止」「结果未知」；其余状态没有标记。 */
export function toolFailureLabel(status: string | undefined): string | undefined {
  if (status === "failed") return "失败";
  if (status === "denied") return "已拒绝";
  if (status === "aborted") return "已停止";
  return status === "outcome-unknown" ? "结果未知" : undefined;
}

/** 带终态的动词：「读取」「读取失败」「已拒绝 删除」「已停止 搜索」。 */
export function toolRowVerb(verb: string, status?: string): string {
  if (status === "failed") return `${verb}失败`;
  const label = toolFailureLabel(status);
  return label ? `${label} ${verb}` : verb;
}

/** 范围用 `·` 接在目标后面；当前目录不写。 */
export function scopedTarget(target: string, scope?: string): string {
  return scope && scope !== "." ? `${target} · ${scope}` : target;
}

/** 「搜索网页 〈关键词〉」「打开网页 〈网址〉」。 */
export function webSearchRowText(row: { readonly mode: "query" | "url"; readonly query?: string; readonly url?: string; readonly status?: string }): string {
  const open = row.mode === "url";
  const target = (open ? row.url : row.query) ?? "";
  return `${toolRowVerb(open ? "打开网页" : "搜索网页", row.status)} ${target}`.trim();
}

/** 删除行只写文件名。 */
export function deleteRowText(filePath: string, status?: string): string {
  const name = filePath.split(/[\\/]+/).filter(Boolean).pop() ?? (filePath || "文件…");
  return `${toolRowVerb("删除", status)} ${name}`;
}

/** 「6 秒」「2 分」「1 分 5 秒」。 */
export function formatDurationZh(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes <= 0) return `${seconds} 秒`;
  return seconds === 0 ? `${minutes} 分` : `${minutes} 分 ${seconds} 秒`;
}

/** 过程折叠头：「工作了 2 分 14 秒」；拿不到耗时时是「查看过程」。 */
export function formatWorkedDuration(durationMs: number | undefined): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs <= 0) return "查看过程";
  return `工作了 ${formatDurationZh(Math.max(1, Math.round(durationMs / 1000)))}`;
}
