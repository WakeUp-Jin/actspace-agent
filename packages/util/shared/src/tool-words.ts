/**
 * 消息流工具行的中文用词（front-中间消息区规范.md「工具行用词」）。桌面端、侧边对话、子 Agent 面板和手机端共用。
 * 行上的字由预览的结构化字段生成；这里只管动词、终态写法和几种固定拼法。
 */
import type { MessageBlock } from "./session/message-block";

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

/** 算一步的消息：每次工具调用一步。思考、文字和任务清单不算。 */
export const STEP_KINDS: ReadonlySet<MessageBlock["kind"]> = new Set<MessageBlock["kind"]>([
  "read", "search", "grep", "glob", "web_search", "deep_search", "media_analysis", "image_generation", "directory_list",
  "delete", "present", "agent", "tool", "bash", "edit_diff", "write_diff",
]);

export function countSteps(messages: readonly MessageBlock[]): number {
  return messages.reduce((count, message) => count + (STEP_KINDS.has(message.kind) ? 1 : 0), 0);
}

/** 过程折叠头：「过程 · 23 步 · 1 分 20 秒」；没有步骤、拿不到耗时的那一段不写，都没有就是「过程」。桌面端和手机端同一套。 */
export function formatProcessLabel(steps: number | undefined, durationMs: number | undefined): string {
  const parts = ["过程"];
  if (steps) parts.push(`${steps} 步`);
  if (durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0) parts.push(formatDurationZh(Math.max(1, Math.round(durationMs / 1000))));
  return parts.join(" · ");
}
