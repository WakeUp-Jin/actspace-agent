import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";

export const OUTPUT_LIMIT = 2000;
export const TRUNCATED_NOTE = "（输出已截断，只留前 2000 字）";
const SUMMARY_LIMIT = 120;

const COMMAND_TOOLS = new Set(["Bash", "commandExecution"]);
const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit", "NotebookEdit", "fileChange"]);

/** 工具名只留字母、数字、`_`、`-`（日志校验的要求）。 */
export function sanitizeToolName(name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9_-]/g, "_");
  return clean.length > 0 ? clean : "tool";
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function clip(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > SUMMARY_LIMIT ? `${line.slice(0, SUMMARY_LIMIT)}…` : line;
}

function firstString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.find((item): item is string => typeof item === "string");
  return undefined;
}

/** 一句摘要：命令本身、文件路径，其他取第一个字符串参数（最多 120 字）。 */
export function summarizeTool(name: string, input: unknown): string {
  const data = record(input);
  if (COMMAND_TOOLS.has(name)) {
    const command = Array.isArray(data.command) ? data.command.filter((part) => typeof part === "string").join(" ") : firstString(data.command);
    if (command) return clip(command);
  }
  if (FILE_TOOLS.has(name)) {
    const changes = Array.isArray(data.changes) ? record(data.changes[0]) : {};
    const path = firstString(data.file_path) ?? firstString(data.path) ?? firstString(data.notebook_path) ?? firstString(changes.path);
    if (path) return clip(path);
  }
  for (const value of Object.values(data)) {
    const text = firstString(value);
    if (text) return clip(text);
  }
  return clip(name);
}

/** 工具参数转成日志里的 JSON（`undefined` 会被日志拒绝）。 */
export function jsonArgs(input: unknown): RuntimeJsonValue {
  if (input === undefined) return {};
  try {
    // perf-allow: one tool call's arguments, once per call.
    return JSON.parse(JSON.stringify(input)) as RuntimeJsonValue;
  } catch {
    return {};
  }
}

export type TruncatedOutput = {
  readonly text: string;
  readonly truncated: boolean;
  readonly detail: readonly RuntimeJsonValue[];
};

/**
 * 输出只留开头 2000 字。截断时最后一行是提示，前面一行写引擎记录文件路径和这次调用在引擎那边的编号；
 * 同样两样也放进结构化的详情，读这条会话的 Agent 和程序都拿得到。
 */
export function truncateOutput(output: string, recordPath: string | undefined, callId: string): TruncatedOutput {
  if (output.length <= OUTPUT_LIMIT) return { text: output, truncated: false, detail: [] };
  const where = [recordPath ? `记录文件：${recordPath}` : undefined, `调用编号：${callId}`].filter(Boolean).join("；");
  return {
    text: `${output.slice(0, OUTPUT_LIMIT)}\n${where}\n${TRUNCATED_NOTE}`,
    truncated: true,
    detail: [{ kind: "engine-output-truncated", ...(recordPath ? { recordPath } : {}), callId, outputLength: output.length, keptLength: OUTPUT_LIMIT }],
  };
}

export function firstLine(text: string): string {
  return text.split("\n").map((line) => line.trim()).find(Boolean) ?? "未知错误";
}

/** 任务内容转成发给引擎的文字：字符串原样，分段内容取文字段，其余转成 JSON。 */
export function contentText(content: RuntimeJsonValue): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = content.flatMap((part) => {
      const data = record(part);
      return typeof data.text === "string" ? [data.text] : typeof part === "string" ? [part] : [];
    });
    if (parts.length > 0) return parts.join("\n");
  }
  const data = record(content);
  if (typeof data.text === "string") return data.text;
  return JSON.stringify(content);
}
