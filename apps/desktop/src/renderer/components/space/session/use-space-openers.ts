import { useCallback, useMemo } from "react";
import type { ComposerAttachment } from "@actspace/shared";
import { openAttachmentPreview } from "../../conversation/open-attachment-preview";
import { useWorkspaceFileLinks } from "../../conversation/use-workspace-file-links";
import { useRightPanel } from "../../right-panel/RightPanelContext";

/** Space 的消息流里点附件、读文件行、文件名、子 Agent 卡片接到当前标签的右栏。放在 `SpaceFileScope` 里面用。 */
export function useSpaceOpeners(sessionId: string) {
  const { openTab } = useRightPanel();
  const { openReadFile, openWorkspaceFile } = useWorkspaceFileLinks();
  const openAttachment = useCallback((attachment: ComposerAttachment) => openAttachmentPreview(openTab, attachment), [openTab]);
  const openSubagent = useCallback((agentId: string | undefined) => {
    openTab({ id: "subagents", kind: "subagents", title: "子 Agent", sessionId, ...(agentId ? { focus: { agentId, view: "chat" as const, revision: Date.now() } } : {}) });
  }, [sessionId, openTab]);
  return useMemo(() => ({ openAttachment, openSubagent, openReadFile, openWorkspaceFile }), [openAttachment, openSubagent, openReadFile, openWorkspaceFile]);
}
