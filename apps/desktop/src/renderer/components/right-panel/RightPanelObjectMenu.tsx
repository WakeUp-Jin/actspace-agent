import { BookOpen, Eye, GitBranch, GitFork, Layers, MessageSquare, Plus } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { useSessionNarrowInput } from "../space/model/use-session-engine";
import { useRightPanel } from "./RightPanelContext";
import { useOpenSideChat } from "./side-chat/use-open-side-chat";

/**
 * 右侧面板「+ 新建对象」菜单（参考 Cursor 顶栏的 +）。
 *
 * 放在右侧折叠按钮左侧，点开后可往右侧面板加对象：
 * - MD 文档：打开「MD 文档」面板（工作区里的 Markdown，树 + 正文，可预览和编辑）。
 * - 改动：打开当前 workspace 的 Git Review。
 * - Context：完整只读上下文视图。
 * - 侧边对话：从当前会话分出一条新对话（本机运行目标才有）。
 * - 子 Agent、后台任务：本机和远端（完整 Agent）会话都有，需要有会话。
 */

export function RightPanelObjectMenu({
  sessionId,
  developmentEnabled = true,
  agentPanelsEnabled = false,
  onOpenReview,
}: {
  sessionId: string | null;
  developmentEnabled?: boolean;
  /** 子 Agent、后台任务两项；读运行目标的 `agentPanels`。 */
  agentPanelsEnabled?: boolean;
  onOpenReview?: () => void;
}) {
  const { openTab } = useRightPanel();
  const sideChat = useOpenSideChat(sessionId);
  // 外部引擎会话没有我们这边的上下文窗口，不给「上下文」。
  const engine = useSessionNarrowInput(sessionId);

  return (
    <div className="flex items-center [-webkit-app-region:no-drag]">
      <Menu>
        <MenuTrigger asChild>
          <button className="chrome-button" type="button" aria-label="新建右侧面板对象" title="新建对象">
            <Plus size={15} />
          </button>
        </MenuTrigger>
        <MenuContent align="end" className="w-[188px]">
          {sideChat.available && !engine ? (
            // 打开失败时 App 在主会话输入框上方提示原因。
            <MenuItem disabled={sideChat.opening} onSelect={() => void sideChat.open().catch(() => undefined)}>
              <GitFork size={15} />
              侧边对话
            </MenuItem>
          ) : null}
          {agentPanelsEnabled ? (
            <>
              <MenuItem disabled={!sessionId} onSelect={() => sessionId && openTab({ id: "subagents", kind: "subagents", title: "子 Agent", sessionId })}>
                <MessageSquare size={15} />
                子 Agent
              </MenuItem>
              <MenuItem disabled={!sessionId} onSelect={() => sessionId && openTab({ id: "background-tasks", kind: "backgroundTasks", title: "后台任务", sessionId })}>
                <Layers size={15} />
                后台任务
              </MenuItem>
            </>
          ) : null}
          {developmentEnabled ? (
            <>
              <MenuItem onSelect={() => openTab({ id: "docs", kind: "docs", title: "MD 文档" })}>
                <BookOpen size={15} />
                MD 文档
              </MenuItem>
              {onOpenReview ? (
                <MenuItem onSelect={onOpenReview}>
                  <GitBranch size={15} />
                  改动
                </MenuItem>
              ) : null}
            </>
          ) : null}
          {engine ? null : (
            <MenuItem onSelect={() => openTab({ id: "context", kind: "context", title: "上下文" })}>
              <Eye size={15} />
              上下文
            </MenuItem>
          )}
        </MenuContent>
      </Menu>
    </div>
  );
}
