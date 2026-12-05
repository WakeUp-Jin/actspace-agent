import { getApprovalReasonNotes } from "@actspace/shared";
import type { ApprovalRequest } from "@actspace/shared/runtime-v2";

export type ApprovalView = {
  readonly kind: "command" | "write" | "delete" | "read" | "tool";
  /** 中文动作标题，不使用 Host 的确认问句。 */
  readonly what: string;
  /** 自定义规则理由，过滤通用提示后按原顺序显示。 */
  readonly notes: readonly string[];
  /** 命令文本（命令类）或路径（文件类）。 */
  readonly detail: string;
  /** 灰色小字：执行环境和影响，知道时才有。 */
  readonly env: string;
};

const FOLD_LIMIT = 8;
const HEAD = 4;
const TAIL = 2;

export function describeApproval(request: ApprovalRequest, command?: string, sandboxed?: boolean): ApprovalView {
  const file = request.resources.find(resource => resource.kind === "file");
  const proc = request.resources.find(resource => resource.kind === "process");
  const notes = request.reasons.flatMap(item => getApprovalReasonNotes(item.message));
  if (proc) return { kind: "command", what: "运行命令", notes, detail: command ?? "", env: (proc.noSandbox === true || sandboxed === false) ? "出沙箱执行" : "" };
  if (file) {
    const kind = file.access === "delete" ? "delete" : file.access === "write" ? "write" : "read";
    const verb = kind === "delete" ? "删除" : kind === "write" ? "修改" : "读取";
    return { kind, what: `${verb}文件`, notes, detail: file.path, env: kind === "delete" ? "会删除文件" : "" };
  }
  return { kind: "tool", what: request.toolName, notes, detail: "", env: "" };
}

/** 超过 8 行的命令只显示前 4 行和后 2 行，中间一行「… 省略 N 行」；没超过时原样返回。 */
export function foldCommand(text: string): { readonly head: string; readonly omitted: number; readonly tail: string } | null {
  const lines = text.split("\n");
  if (lines.length <= FOLD_LIMIT) return null;
  return { head: lines.slice(0, HEAD).join("\n"), omitted: lines.length - HEAD - TAIL, tail: lines.slice(-TAIL).join("\n") };
}
