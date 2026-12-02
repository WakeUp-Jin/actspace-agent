import type { ApprovalRequest } from "@actspace/shared/runtime-v2";

export type ApprovalView = {
  readonly kind: "command" | "write" | "delete" | "read" | "tool";
  /** 一句话说明要做什么：请求自带的说明，没有时按工具生成。 */
  readonly what: string;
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
  const reason = request.reasons.find(item => item.message?.trim())?.message.trim() ?? "";
  if (proc) return { kind: "command", what: reason || "运行命令", detail: command ?? "", env: (proc.noSandbox === true || sandboxed === false) ? "出沙箱执行" : "" };
  if (file) {
    const kind = file.access === "delete" ? "delete" : file.access === "write" ? "write" : "read";
    const verb = kind === "delete" ? "删除" : kind === "write" ? "修改" : "读取";
    return { kind, what: reason || `${verb} ${file.path}`, detail: file.path, env: kind === "delete" ? "会删除文件" : "" };
  }
  return { kind: "tool", what: reason || request.toolName, detail: "", env: "" };
}

/** 超过 8 行的命令只显示前 4 行和后 2 行，中间一行「… 省略 N 行」；没超过时原样返回。 */
export function foldCommand(text: string): { readonly head: string; readonly omitted: number; readonly tail: string } | null {
  const lines = text.split("\n");
  if (lines.length <= FOLD_LIMIT) return null;
  return { head: lines.slice(0, HEAD).join("\n"), omitted: lines.length - HEAD - TAIL, tail: lines.slice(-TAIL).join("\n") };
}
