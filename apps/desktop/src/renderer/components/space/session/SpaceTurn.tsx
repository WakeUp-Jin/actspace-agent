import { useCallback, type ComponentProps } from "react";
import type { ComposerAttachment } from "@actspace/shared";
import { openAttachmentPreview } from "../../conversation/open-attachment-preview";
import { TurnView } from "../../conversation/TurnView";
import { useWorkspaceFileLinks } from "../../conversation/use-workspace-file-links";
import { useRightPanel } from "../../right-panel/RightPanelContext";

/** Space 里的一轮对话：点附件、读文件行、文件名、子 Agent 卡片接到当前标签的右栏。放在 `SpaceFileScope` 里面用。 */
export function SpaceTurn(props: Omit<ComponentProps<typeof TurnView>, "onOpenAttachmentPreview" | "onOpenReadFile" | "onOpenWorkspaceFile" | "onOpenSubagent">) {
  const { openTab } = useRightPanel();
  const { openReadFile, openWorkspaceFile } = useWorkspaceFileLinks();
  const sessionId = props.sessionId;
  const openAttachment = useCallback((attachment: ComposerAttachment) => openAttachmentPreview(openTab, attachment), [openTab]);
  const openSubagent = useCallback((agentId: string | undefined) => {
    if (sessionId) openTab({ id: "subagents", kind: "subagents", title: "子 Agent", sessionId, ...(agentId ? { focus: { agentId, view: "chat" as const, revision: Date.now() } } : {}) });
  }, [sessionId, openTab]);
  return (
    <TurnView
      {...props}
      onOpenAttachmentPreview={openAttachment}
      onOpenReadFile={openReadFile}
      onOpenWorkspaceFile={openWorkspaceFile}
      onOpenSubagent={openSubagent}
    />
  );
}
