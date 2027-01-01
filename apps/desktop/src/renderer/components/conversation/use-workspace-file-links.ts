import { useCallback, useEffect, useRef } from "react";
import { localExecutionRoot } from "../../target/run-target";
import { openRemoteFile } from "../../hooks/remoteArtifact";
import { useActiveSession } from "../../session/active-session-context";
import { useRunTargetContext } from "../../target/run-target-context";
import { useRightPanel } from "../right-panel/RightPanelContext";
import { findSessionAttachment } from "../../session/session-attachments";
import { useTranscriptReader } from "../../session/transcript-context";
import { useOpenSessionAttachment, useOpenWorkspacePath } from "../files/open-file-fallback-context";
import { READ_ERROR_TEXT, readFailureTab } from "../right-panel/workspaceFileTab";
import type { ReadMessageBlock } from "./render-message";

/** 工作区内的相对路径：非空、不是 `.`、不是绝对路径（含 Windows 盘符）、不含 `..`。 */
export function isSafeWorkspaceRelativePath(filePath: string): boolean {
  return filePath.length > 0
    && filePath !== "."
    && !filePath.startsWith("/")
    && !/^[A-Za-z]:[\\/]/.test(filePath)
    && !filePath.split(/[\\/]+/).includes("..");
}

/**
 * 会话里点文件（读文件工具行、回复里的文件链接）在右侧面板打开：
 * 远端会话从 Host 读，本机从当前工作区读；读不到时打开一个说明失败的 Tab。
 * 本机文件走统一打开路由：Markdown / 图片在面板里打开，其余交给系统默认应用。
 * 工作区里没有、但文件名与本会话某个附件完全相同时，打开那个附件。
 */
export function useWorkspaceFileLinks() {
  const { sessionId } = useActiveSession();
  const { target, selectedWorkspaceRoot } = useRunTargetContext();
  const workspaceRoot = localExecutionRoot(target, selectedWorkspaceRoot)?.trim();
  const isRemoteTarget = target.kind === "remote";
  const { openTab, beginFileOpen } = useRightPanel();
  const openPath = useOpenWorkspacePath();
  const openAttachment = useOpenSessionAttachment();
  const readMessages = useTranscriptReader();
  const owner = useRef(0);
  useEffect(() => {
    owner.current += 1;
    return () => { owner.current += 1; };
  }, [sessionId, workspaceRoot, target.kind === "remote" ? target.hostId : target.kind]);
  /** `line`（1 起始）只在本机打开 Markdown 时生效：「文档」面板滚到该行；其他文件、远端会话忽略。 */
  const openReadFile = useCallback(async (message: ReadMessageBlock, line?: number, keep = false) => {
    const relativePath = message.filePath.trim();
    const open = beginFileOpen ? beginFileOpen(relativePath, keep) : openTab;
    if (!open) return;
    const requestOwner = owner.current;
    const openIfCurrent = (tab: Parameters<typeof openTab>[0]) => {
      if (requestOwner === owner.current) open(tab);
      else if (beginFileOpen) open(tab, true);
    };
    if (isRemoteTarget && sessionId) {
      try { await openRemoteFile(sessionId, relativePath, openIfCurrent); }
      catch { openIfCurrent({ id: `remote-error:${sessionId}:${relativePath}`, kind: "text", title: relativePath.split("/").at(-1) || "远端文件", displayPath: relativePath, content: "远端文件读取失败，请确认连接后重试。" }); }
      return;
    }
    if (!isSafeWorkspaceRelativePath(relativePath)) return;
    let result = workspaceRoot
      ? await openPath({ workspaceRoot, relativePath, openTab: openIfCurrent, ...(line !== undefined ? { line } : {}) })
      : undefined;
    let notFound = result?.ok === false && result.reason === "error" && result.notFound === true;
    if (!result || notFound) {
      if (requestOwner !== owner.current) return;
      const attachment = findSessionAttachment(sessionId, readMessages(), relativePath.replace(/^\.\//, ""));
      if (attachment && sessionId) {
        result = await openAttachment({ sessionId, ...attachment });
        notFound = false;
      }
    }
    if (result?.ok === false && result.reason === "error") {
      const message = notFound ? READ_ERROR_TEXT.not_found : result.message;
      openIfCurrent(readFailureTab(relativePath, relativePath.split(/[\\/]/).pop() || relativePath, { workspaceRoot }, message, notFound || !workspaceRoot));
    }
  }, [isRemoteTarget, sessionId, openTab, beginFileOpen, openPath, openAttachment, readMessages, workspaceRoot]);
  const openWorkspaceFile = useCallback((path: string, line?: number, keep = false) => {
    const normalizedPath = path.replace(/^file:\/\//i, "").replace(/\\/g, "/");
    const root = workspaceRoot?.replace(/\\/g, "/").replace(/\/+$/, "");
    const relativePath = normalizedPath.startsWith(`${root ?? ""}/`)
      ? normalizedPath.slice((root ?? "").length + 1)
      : normalizedPath;
    if (!isSafeWorkspaceRelativePath(relativePath)) return;
    void openReadFile({ filePath: relativePath } as ReadMessageBlock, line, keep);
  }, [openReadFile, workspaceRoot]);
  return { openReadFile, openWorkspaceFile, workspaceRoot: isRemoteTarget ? undefined : workspaceRoot || undefined };
}
