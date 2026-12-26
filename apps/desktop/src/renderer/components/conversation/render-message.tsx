import { hasReadableText, type MessageBlock } from "@actspace/shared";
import { Check, GitBranch, LoaderCircle } from "lucide-react";
import { memo, useEffect, useState } from "react";
import { getSessionToolDetail } from "../../api/sessions";
import { blockOrigin } from "../../session/tool-origin";
import { AgentRunBlock } from "../messages/AgentRunBlock";
import { AssistantReply } from "../messages/AssistantReply";
import { BackgroundNoticeRow } from "../messages/BackgroundNoticeRow";
import { BashRunBlock } from "../messages/BashRunBlock";
import { CompactCommandBlock } from "../messages/CompactCommandBlock";
import { DeepSearchBlock } from "../messages/DeepSearchBlock";
import { DeleteFileBlock } from "../messages/DeleteFileBlock";
import { FileDiffBlock } from "../messages/FileDiffBlock";
import { messageFlowKind } from "../messages/messageFlowStyles";
import { ServerTagged } from "../messages/ServerTag";
import { SubagentMessageCard } from "../messages/SubagentMessageCard";
import { ThinkingBlock } from "../messages/ThinkingBlock";
import { TodoListBlock } from "../messages/TodoListBlock";
import { ToolLogLine } from "../messages/ToolLogLine";
import { ToolLogShimmer } from "../messages/ToolLogShimmer";
import { getToolLogRunningTextAttrs, TOOL_LOG_LINE_TEXT_RUNNING_CLASS } from "../messages/toolLogStyles";
import { UserMessage } from "../messages/UserMessage";
import { cn } from "../ui/cn";
import { sameShallow } from "./same-shallow";

export type ReadMessageBlock = Extract<MessageBlock, { kind: "read" }>;
/** 打开右侧「子 Agent」并选中这个子智能体（对话卡片、通知行、`send_message` / 停止子智能体的 `task_stop` 行共用）；没有 id 时只打开列表。 */
export type SubagentOpenHandler = (agentId: string | undefined) => void;

const TURN_STATUS_LINE_CLASS = "turn-status-line w-fit py-0.5 text-act-sm leading-snug";
const TURN_STATUS_LINE_ERROR_CLASS = "is-error text-on-danger";
const MODEL_WAITING_DELAY_MS = 300;

function DeferredToolMessage({
  message,
  className,
  onOpenSubagent,
  replyCompleted,
  onOpenReadFile,
  onOpenWorkspaceFile,
}: {
  message: MessageBlock;
  className?: string;
  onOpenSubagent?: SubagentOpenHandler;
  replyCompleted: boolean;
  onOpenReadFile?: (message: ReadMessageBlock) => void;
  onOpenWorkspaceFile?: (path: string, line?: number) => void;
}) {
  const [blocks, setBlocks] = useState<MessageBlock[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    if (loading || !message.deferredToolDetail) return;
    setLoading(true);
    setError(null);
    try {
      setBlocks(await getSessionToolDetail(message.deferredToolDetail));
    } catch (e) {
      setError(e instanceof Error ? e.message : "工具详情加载失败");
    } finally {
      setLoading(false);
    }
  };
  const visible = blocks ?? [{ ...message, deferredToolDetail: undefined }];
  return (
    <div className={className} aria-busy={loading}>
      {visible.map((block) =>
        renderMessage(
          { ...block, renderKey: block.id === message.id ? message.renderKey : block.renderKey },
          undefined,
          onOpenSubagent,
          replyCompleted,
          onOpenReadFile,
          onOpenWorkspaceFile,
          blocks
            ? undefined
            : () => {
                void load();
              },
        ),
      )}
      {loading && <p role="status">正在加载工具详情…</p>}
      {error && (
        <p role="alert" className="text-act-xs leading-4 text-text-muted">
          {error}（收起后重新展开可重试）
        </p>
      )}
    </div>
  );
}

const REMOTE_TOOL_KINDS = new Set<MessageBlock["kind"]>([
  "read", "search", "grep", "glob", "web_search", "media_analysis", "image_generation",
  "directory_list", "delete", "present", "tool", "bash", "edit_diff", "write_diff",
]);

/**
 * 远端服务器执行的工具行带服务器标签（front-中间消息区规范「远端工具的服务器标签」）。
 * 包装组件用同一个 key，块的种类在执行中到完成之间变化（通用行变成 bash / 读文件行）时也不会重挂，淡出状态得以保留。
 */
export function renderMessage(
  message: MessageBlock,
  className?: string,
  onOpenSubagent?: SubagentOpenHandler,
  replyCompleted = false,
  onOpenReadFile?: (message: ReadMessageBlock) => void,
  onOpenWorkspaceFile?: (path: string, line?: number) => void,
  onExpand?: () => void,
) {
  const row = renderMessageRow(message, className, onOpenSubagent, replyCompleted, onOpenReadFile, onOpenWorkspaceFile, onExpand);
  if (!REMOTE_TOOL_KINDS.has(message.kind)) return row;
  const origin = blockOrigin(message);
  if (!origin) return row;
  const key = message.renderKey ?? message.id;
  return (
    <ServerTagged key={key} message={message} origin={origin}>
      {row}
    </ServerTagged>
  );
}

function renderMessageRow(
  message: MessageBlock,
  className?: string,
  onOpenSubagent?: SubagentOpenHandler,
  replyCompleted = false,
  onOpenReadFile?: (message: ReadMessageBlock) => void,
  onOpenWorkspaceFile?: (path: string, line?: number) => void,
  onExpand?: () => void,
) {
  const renderKey = message.renderKey ?? message.id;
  // Child-session cards already have a compact summary and their own detail panel.
  if (message.deferredToolDetail && message.kind !== "agent")
    return (
      <DeferredToolMessage
        key={renderKey}
        message={message}
        className={className}
        onOpenSubagent={onOpenSubagent}
        replyCompleted={replyCompleted}
        onOpenReadFile={onOpenReadFile}
        onOpenWorkspaceFile={onOpenWorkspaceFile}
      />
    );

  switch (message.kind) {
    case "user":
      return <UserMessage key={renderKey} message={message} />;
    case "assistant":
      return <AssistantReply key={renderKey} message={message} onOpenWorkspaceFile={onOpenWorkspaceFile} />;
    case "thinking":
      return <ThinkingBlock key={renderKey} message={message} className={className} replyCompleted={replyCompleted} />;
    case "agent":
      return <AgentRunBlock key={renderKey} message={message} className={className} onOpen={onOpenSubagent} />;
    case "bash":
      return (
        <BashRunBlock
          key={renderKey}
          message={message}
          replyCompleted={replyCompleted}
          onExpand={onExpand}
          onOpenWorkspaceFile={onOpenWorkspaceFile}
        />
      );
    case "context_compaction":
      return <CompactCommandBlock key={renderKey} message={message} className={className} />;
    case "background_notice":
      // 子智能体来信是卡片，Bash 通知仍是分隔行（front-子Agent与后台任务规范 §2.1）。
      return message.taskKind === "agent_message" ? (
        <SubagentMessageCard key={renderKey} message={message} onOpenSubagent={onOpenSubagent} />
      ) : (
        <BackgroundNoticeRow key={renderKey} message={message} onOpenSubagent={onOpenSubagent} />
      );
    case "workspace_preparation":
      return <WorkspacePreparationBlock key={renderKey} message={message} />;
    case "todo":
      return <TodoListBlock key={renderKey} message={message} className={className} />;
    case "deep_search":
      return <DeepSearchBlock key={renderKey} message={message} className={className} onExpand={onExpand} />;
    case "read":
    case "search":
    case "grep":
    case "glob":
    case "web_search":
    case "media_analysis":
    case "image_generation":
    case "directory_list":
    case "delete":
    case "present":
    case "tool":
      if (message.kind === "delete" && message.status === "pending") {
        return <DeleteFileBlock key={renderKey} message={message} className={className} />;
      }
      return (
        <ToolLogLine
          key={renderKey}
          message={message}
          className={className}
          onOpenFile={onOpenReadFile}
          onExpand={onExpand}
          onOpenSubagent={onOpenSubagent}
        />
      );
    case "error":
      // 运行失败：独立的错误状态行，不进工具过程。
      return (
        <div key={renderKey} className={cn(TURN_STATUS_LINE_CLASS, TURN_STATUS_LINE_ERROR_CLASS)}>
          {message.content || message.title}
        </div>
      );
    case "status":
      if (message.id.endsWith(":model-wait") || message.id === "model-wait") {
        return <ModelWaitingStatus key={renderKey} content={message.content} />;
      }
      return (
        <div
          key={renderKey}
          className={cn(TURN_STATUS_LINE_CLASS, message.tone === "error" ? TURN_STATUS_LINE_ERROR_CLASS : "text-text-faint")}
        >
          {message.content}
        </div>
      );
    case "edit_diff":
    case "write_diff":
      return <FileDiffBlock key={renderKey} message={message} className={className} onExpand={onExpand} />;
  }
}

function WorkspacePreparationBlock({ message }: { message: Extract<MessageBlock, { kind: "workspace_preparation" }> }) {
  const completed = message.status === "completed";
  return (
    <details
      className="group/worktree rounded-act-md border border-line bg-surface-subtle/70 px-3 py-2 text-act-sm leading-5 text-text-muted"
      open={!completed}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 text-text-main">
        {completed ? <Check size={15} aria-hidden="true" /> : <LoaderCircle className="animate-spin" size={15} aria-hidden="true" />}
        <span className="font-medium">{completed ? "已创建工作树" : "正在创建工作树"}</span>
        {completed && message.durationMs !== undefined ? (
          <span className="text-act-xs leading-4 text-text-faint">
            {Math.max(0, message.durationMs / 1000).toFixed(1)}s
          </span>
        ) : null}
      </summary>
      <div className="mt-2 grid gap-1.5 border-t border-line pt-2 text-act-xs leading-5 text-text-faint">
        <div className="flex items-center gap-1.5 text-text-muted">
          <GitBranch size={13} aria-hidden="true" />
          <span>{message.branch ?? `基于 ${message.baseBranch}`}</span>
        </div>
        {message.workspaceRoot ? <code className="break-all font-mono">{message.workspaceRoot}</code> : null}
        {message.baseCommit ? <span>基准提交 {message.baseCommit.slice(0, 8)}</span> : null}
        {completed ? <span>未自动运行本地环境配置。</span> : null}
      </div>
    </details>
  );
}

function ModelWaitingStatus({ content }: { content: string }) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), MODEL_WAITING_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);

  if (!visible) {
    return null;
  }

  return (
    <div
      className={cn(TURN_STATUS_LINE_CLASS, "text-text-faint px-[var(--conversation-text-inset)]")}
      role="status"
      aria-live="polite"
    >
      <span className={TOOL_LOG_LINE_TEXT_RUNNING_CLASS} {...getToolLogRunningTextAttrs(content)}>
        {content}
        <ToolLogShimmer text={content} />
      </span>
    </div>
  );
}

/**
 * Preserve message/usage data, but do not give empty or punctuation-only assistant text (a lone「.」between tool calls) a prose gap.
 */
function listedMessages(messages: MessageBlock[]): MessageBlock[] {
  return messages.filter((message) => message.kind !== "assistant" || hasReadableText(message.content));
}

type MessageFlowItemProps = {
  message: MessageBlock;
  onOpenSubagent: SubagentOpenHandler | undefined;
  replyCompleted: boolean;
  onOpenReadFile: ((message: ReadMessageBlock) => void) | undefined;
  onOpenWorkspaceFile: ((path: string, line?: number) => void) | undefined;
};

/**
 * 一行消息。还在跑的一轮全部平铺，内容没变的行不重画。
 * 比的是内容而不是对象：没落盘的块每来一段输出都会重新生成一遍，`createdAt` 也跟着变（`streamingStateToBlocks`）。
 */
const MessageFlowItem = memo(function MessageFlowItem({ message, onOpenSubagent, replyCompleted, onOpenReadFile, onOpenWorkspaceFile }: MessageFlowItemProps) {
  return (
    <div className="message-flow-item" data-flow-kind={messageFlowKind(message)}>
      {renderMessage(message, undefined, onOpenSubagent, replyCompleted, onOpenReadFile, onOpenWorkspaceFile)}
    </div>
  );
}, (previous, next) => previous.replyCompleted === next.replyCompleted
  && previous.onOpenSubagent === next.onOpenSubagent
  && previous.onOpenReadFile === next.onOpenReadFile
  && previous.onOpenWorkspaceFile === next.onOpenWorkspaceFile
  && sameShallow(previous.message, next.message, "createdAt"));

export function renderMessageList(
  messages: MessageBlock[],
  onOpenSubagent?: SubagentOpenHandler,
  replyCompleted = false,
  onOpenReadFile?: (message: ReadMessageBlock) => void,
  onOpenWorkspaceFile?: (path: string, line?: number) => void,
) {
  return listedMessages(messages)
    .map((message) => (
      <MessageFlowItem
        key={message.renderKey ?? message.id}
        message={message}
        onOpenSubagent={onOpenSubagent}
        replyCompleted={replyCompleted}
        onOpenReadFile={onOpenReadFile}
        onOpenWorkspaceFile={onOpenWorkspaceFile}
      />
    ));
}
