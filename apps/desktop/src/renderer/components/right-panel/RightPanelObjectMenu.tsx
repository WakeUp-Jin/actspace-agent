import { BookOpen, Eye, GitFork, Layers, MessageSquare } from "lucide-react";
import { useSessionNarrowInput } from "../space/model/use-session-engine";
import { AddPanelMenu, type PanelMenuItem } from "./AddPanelMenu";
import { useRightPanel } from "./RightPanelContext";
import { useOpenSideChat } from "./side-chat/use-open-side-chat";

export function RightPanelObjectMenu({
  sessionId,
  developmentEnabled = true,
  agentPanelsEnabled = false,
}: {
  sessionId: string | null;
  developmentEnabled?: boolean;
  /** 子 Agent、后台任务两项；读运行目标的 `agentPanels`。 */
  agentPanelsEnabled?: boolean;
}) {
  const { tabs, openTab } = useRightPanel();
  const sideChat = useOpenSideChat(sessionId);
  const engine = useSessionNarrowInput(sessionId);
  const items: PanelMenuItem[] = [];
  if (sideChat.available && !engine) {
    // 新建操作不占用某个标签 ID，每个侧边对话都有自己的标签。
    items.push({
      id: "side-chat",
      label: "新建侧边对话",
      icon: <GitFork size={15} />,
      disabled: sideChat.opening,
      onSelect: () => void sideChat.open().catch(() => undefined),
    });
  }
  if (agentPanelsEnabled) {
    items.push(
      {
        id: "subagents",
        label: "子 Agent",
        icon: <MessageSquare size={15} />,
        disabled: !sessionId,
        onSelect: () => sessionId && openTab({ id: "subagents", kind: "subagents", title: "子 Agent", sessionId }),
      },
      {
        id: "background-tasks",
        label: "后台任务",
        icon: <Layers size={15} />,
        disabled: !sessionId,
        onSelect: () => sessionId && openTab({ id: "background-tasks", kind: "backgroundTasks", title: "后台任务", sessionId }),
      },
    );
  }
  if (developmentEnabled) {
    items.push({
      id: "docs",
      label: "MD 文档",
      icon: <BookOpen size={15} />,
      onSelect: () => openTab({ id: "docs", kind: "docs", title: "MD 文档" }),
    });
  }
  if (!engine) {
    items.push({
      id: "context",
      label: "上下文",
      icon: <Eye size={15} />,
      onSelect: () => openTab({ id: "context", kind: "context", title: "上下文" }),
    });
  }
  const openIds = new Set(tabs.map((tab) => tab.id));
  return <AddPanelMenu items={items.filter((item) => !openIds.has(item.id))} />;
}
