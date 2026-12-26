import { Activity, BookOpen, ChartColumn, Eye, FolderTree, GitBranch, LayoutList, MessageSquare, ScrollText, Users, type LucideIcon } from "lucide-react";
import type { PanelTabId } from "../model/view-store";

// 右栏标签种类的图标：和普通会话右栏对得上的种类（子 Agent、Review、上下文）用同一个图标。
const ICONS: Record<PanelTabId, LucideIcon> = {
  activity: Activity,
  board: LayoutList,
  members: Users,
  library: BookOpen,
  stats: ChartColumn,
  instructions: ScrollText,
  review: GitBranch,
  context: Eye,
  subagents: MessageSquare,
  files: FolderTree,
};

export function PanelKindIcon({ kind, size = 15 }: { kind: PanelTabId; size?: number }) {
  const Icon = ICONS[kind];
  return <Icon size={size} aria-hidden="true" />;
}
