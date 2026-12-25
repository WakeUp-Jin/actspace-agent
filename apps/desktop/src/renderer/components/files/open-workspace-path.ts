import type { WorkspaceOpenFileResult } from "@actspace/shared";
import { workspacesApi } from "../../api/workspaces";
import { READ_ERROR_TEXT, tabFromFile } from "../right-panel/workspaceFileTab";
import type { RightPanelTab } from "../right-panel/RightPanelContext";
import { classifyWorkspaceFile } from "./workspace-file-kind";

export { classifyWorkspaceFile, type WorkspaceFileOpenKind } from "./workspace-file-kind";

/**
 * 「点一个工作区文件」的统一路由（本机会话；远端 Host 会话走 `hooks/remoteArtifact.ts`，不经过这里）。
 * Markdown 打开右侧「MD 文档」面板并在树里选中、展开到该文件；图片开预览标签；
 * 其余全部交给系统：`.html` / `.htm` 进默认浏览器，其他进默认应用。
 * 设计见 `docs/design-docs/架构优化/01-功能减法设计.md` 第 2 节和 `front-文档面板规范.md`。
 */

export type OpenWorkspacePathResult =
  | { ok: true }
  /** 系统里没有任何应用能打开这个文件：调用方弹兜底对话框，不再另外提示。 */
  | { ok: false; reason: "no_app"; relativePath: string }
  /** `notFound`：工作区里没有这个文件，调用方可以换别的来源。 */
  | { ok: false; reason: "error"; message: string; notFound?: true };

export const OPEN_ERROR_TEXT = "无法打开这个文件。";

function readFailure(error: "not_found" | "escapes_root" | "not_a_file"): OpenWorkspacePathResult {
  return { ok: false, reason: "error", message: READ_ERROR_TEXT[error], ...(error === "not_found" ? { notFound: true as const } : {}) };
}

export function externalFailure(result: WorkspaceOpenFileResult, relativePath: string): OpenWorkspacePathResult {
  if (result.ok) return { ok: true };
  if (result.error === "no_application") return { ok: false, reason: "no_app", relativePath };
  return { ok: false, reason: "error", message: OPEN_ERROR_TEXT };
}

export type OpenWorkspacePathInput = {
  workspaceRoot: string;
  relativePath: string;
  /** 1 起始的行号（如 `a.md:12`）。只有打开 Markdown 时才传给文档面板，其他文件交给外部应用，忽略。 */
  line?: number;
  openTab: (tab: RightPanelTab) => void;
};

/** `openWorkspacePath` 的函数形状；组件里经 `useOpenWorkspacePath()` 拿到的是会弹兜底对话框的版本。 */
export type OpenWorkspacePath = (input: OpenWorkspacePathInput) => Promise<OpenWorkspacePathResult>;

export async function openWorkspacePath({ workspaceRoot, relativePath, line, openTab }: OpenWorkspacePathInput): Promise<OpenWorkspacePathResult> {
  try {
    if (classifyWorkspaceFile(relativePath) === "external") {
      const opened = await workspacesApi.openFile({ workspaceRoot, relativePath, action: "open" });
      // main 对「不存在」和「越界」都只回 invalid_target，失败后再查一次原因。
      if (!opened.ok && opened.error === "invalid_target") {
        const { error } = await workspacesApi.statFile({ workspaceRoot, relativePath });
        if (error) return readFailure(error);
      }
      return externalFailure(opened, relativePath);
    }
    if (classifyWorkspaceFile(relativePath) === "markdown") {
      // 只确认文件还在：正文由文档面板自己读（读取、草稿、新鲜度都归它管）。
      const stat = await workspacesApi.statFile({ workspaceRoot, relativePath });
      if (stat.error === "not_found" || stat.error === "escapes_root" || stat.error === "not_a_file") {
        return readFailure(stat.error);
      }
      openTab({ id: "docs", kind: "docs", title: "MD 文档", select: stat.relativePath || relativePath, ...(line !== undefined ? { line } : {}) });
      return { ok: true };
    }
    const result = await workspacesApi.readFile({ workspaceRoot, relativePath });
    if (result.error === "not_found" || result.error === "escapes_root") {
      return readFailure(result.error);
    }
    openTab(tabFromFile(result, { workspaceRoot }));
    return { ok: true };
  } catch {
    return { ok: false, reason: "error", message: "文件读取失败。" };
  }
}
