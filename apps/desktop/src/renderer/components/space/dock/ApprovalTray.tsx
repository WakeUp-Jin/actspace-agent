import { memo, useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { ApprovalTailText, getApprovalReasonNotes } from "../../messages/ApprovalParts";
import { ServerTagPill } from "../../messages/ServerTag";
import { Button } from "../../ui/Button";
import { cn } from "../../ui/cn";
import { IconButton } from "../../ui/IconButton";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/Tooltip";
import { AgentAvatar, SpaceAvatar } from "../avatar/AgentAvatar";
import { sessionGrantOf } from "../model/remote-member";
import { COORD_TAB } from "../model/space-selectors";
import { ApprovalPartialError, DECIDE_FAILED_MESSAGE, type ApprovalDecision, type ApprovalItem } from "./use-approval-queue";

// 审批托盘：输入区上方的一张琥珀色卡片，一次处理一个。正在看的成员的审批已经在眼前，由调用方先去掉，不进托盘。
// 宽度由外层 SpaceDock 给（和输入框同宽）。
const TRAY_CLASS =
  "flex w-full items-center gap-2.5 rounded-act-lg border border-warning/25 bg-warning-soft py-2.5 pr-3 pl-3";
const DOT_CLASS = "absolute -right-px -bottom-px size-2 rounded-act-pill border border-surface bg-warning motion-safe:animate-pulse";

export type ApprovalTrayProps = {
  items: readonly ApprovalItem[];
  onView: (item: ApprovalItem) => void;
  /** 失败时抛错（或 reject），托盘把 `message` 写成红字，不关。 */
  onDecide: (item: ApprovalItem, decision: ApprovalDecision) => void | Promise<void>;
};

function TrayAvatar({ item }: { item: ApprovalItem }) {
  return (
    <span className="relative inline-flex shrink-0" aria-hidden="true">
      {item.tabKey === COORD_TAB
        ? <SpaceAvatar avatar={item.avatar} size={22} />
        : <AgentAvatar id={item.tabKey} avatar={item.avatar} local={item.local} size={22} />}
      <span className={DOT_CLASS} />
    </span>
  );
}

const TrayCard = memo(function TrayCard({ item, index, total, busy, error, onPrev, onNext, onView, onDecide }: {
  item: ApprovalItem;
  index: number;
  total: number;
  busy: boolean;
  error: string | null;
  onPrev: () => void;
  onNext: () => void;
  onView: (item: ApprovalItem) => void;
  onDecide: (item: ApprovalItem, decision: ApprovalDecision) => void;
}) {
  const preview = item.approval.recovery?.preview;
  const command = item.approval.command || (preview?.kind === "bash" ? preview.command : undefined);
  const file = preview && (preview.kind === "read" || preview.kind === "write" || preview.kind === "edit_diff" || preview.kind === "delete") ? preview : undefined;
  const directory = preview?.kind === "directory_list" ? preview : undefined;
  const action = command || preview?.kind === "bash" ? "想运行命令"
    : file?.kind === "delete" ? "想删除文件" : file?.kind === "write" || file?.kind === "edit_diff" ? "想写文件" : file ? "想读取文件"
    : directory ? "想查看目录" : undefined;
  const target = command || file?.filePath || directory?.path;
  // 工作量只与这一条审批的说明长度成正比，不扫描会话历史。通用确认句沿用聊天审批卡的过滤规则。
  // 没有可用目标（恢复出来的预览没带路径，或是通用审批）时，审批里的资源摘要就是作答前唯一能看到的对象，不能丢。
  const notes = getApprovalReasonNotes(item.approval.reason);
  const fallback = target ? [] : getApprovalReasonNotes(item.approval.summary);
  // Bash 的执行目的：和会话内审批卡同一份预览里的 intent，作答前直接读到，不用点「查看」。
  const intent = preview?.kind === "bash" ? preview.intent?.trim() : undefined;
  const notesText = [...new Set([...(intent ? [intent] : []), ...fallback, ...notes])].join(" ");
  // 「本会话都允许」只给远程成员，且请求带着可复用的建议才有。
  // 借手：协调 Agent 在别的服务上执行的操作（`item.remote` 为空），来源和实际工具直接取自请求的 origin，命令已经是脱敏后的。
  const origin = item.approval.origin;
  const originPill = origin?.serverName ? <ServerTagPill name={origin.serverName} tool={origin.tool || undefined} /> : null;
  const canSession = item.remote !== undefined && sessionGrantOf(item.approval) !== undefined;
  // 甲：一条审批一行（头像、成员名、动作、对象），有原因时多一行；对象和原因都只截断不滚动，全文放 title，要看全文点「查看」。
  // 文字列有最小宽度：放不下「头像 + 文字 + 按钮」时按钮整排掉到下一行靠右，文字不被挤成几行。
  return (
    <div className={cn(TRAY_CLASS, "flex-wrap")} role="group" aria-label="待你决定的操作">
      <TrayAvatar item={item} />
      <div className="min-w-56 flex-1">
        <div className="flex min-w-0 items-baseline gap-1.5 text-act-sm" data-tray-title>
          {action ? (
            <>
              <span className="shrink-0 font-medium text-text-main">{item.agentName}</span>
              <span className="shrink-0 text-text-muted">{action}</span>
              {originPill}
              {target ? (command ? <code className="min-w-0 truncate font-mono text-act-xs text-text-main" title={target} data-tray-target>{target}</code>
                : <code className="flex min-w-0 font-mono text-act-xs text-text-main" data-tray-target><ApprovalTailText text={target} /></code>) : null}
            </>
          ) : (
            <>
              <span className="min-w-0 truncate text-text-muted"><span className="font-medium text-text-main">{item.agentName}</span> 有一个操作等你决定</span>
              {originPill}
            </>
          )}
        </div>
        {notesText ? <div className="truncate text-act-xs text-text-muted" title={notesText} data-tray-reason>{notesText}</div> : null}
        {error ? <div className="text-act-xs text-danger" role="alert">{error}</div> : null}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {total > 1 ? (
          <>
            <IconButton label="上一个" size="xs" onClick={onPrev}><ChevronLeft size={14} aria-hidden="true" /></IconButton>
            <span className="text-act-xs text-text-muted tabular-nums">{index + 1}/{total}</span>
            <IconButton label="下一个" size="xs" onClick={onNext}><ChevronRight size={14} aria-hidden="true" /></IconButton>
          </>
        ) : null}
        <Button variant="ghost" size="xs" onClick={() => onView(item)}>查看</Button>
        {item.approval.toolName === "computer_use" ? (
          <span className="text-act-xs text-text-muted">请在本机会话中处理操控请求。</span>
        ) : <>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="danger" size="xs" disabled={busy} onClick={() => onDecide(item, "approve-full-access")}>完全权限</Button>
            </TooltipTrigger>
            <TooltipContent side="top" align="end">允许这一次，并把 {item.agentName} 切换为完全权限，它以后不再问。只改 {item.agentName}。</TooltipContent>
          </Tooltip>
          <Button variant="secondary" size="xs" disabled={busy} onClick={() => onDecide(item, "reject")}>拒绝</Button>
          {canSession ? <Button variant="secondary" size="xs" disabled={busy} onClick={() => onDecide(item, "approve-session")}>本会话都允许</Button> : null}
          <Button variant="primary" size="xs" disabled={busy} onClick={() => onDecide(item, "approve")}>允许</Button>
        </>}
      </div>
    </div>
  );
});

export function ApprovalTray({ items, onView, onDecide }: ApprovalTrayProps): JSX.Element | null {
  const [index, setIndex] = useState(0);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  // carry：这一条已经允许、已从队列移走（只是后面切换权限没成功），红字留在现在显示的这一条上，直到下一次操作。
  const [failure, setFailure] = useState<{ key: string; message: string; carry: boolean } | null>(null);
  const total = items.length;
  const at = Math.min(index, Math.max(total - 1, 0));
  useEffect(() => { if (index !== at) setIndex(at); }, [index, at]);
  useEffect(() => { if (total === 0) setFailure(null); }, [total]);

  const prev = useCallback(() => setIndex((value) => (total === 0 ? 0 : (value - 1 + total) % total)), [total]);
  const next = useCallback(() => setIndex((value) => (total === 0 ? 0 : (value + 1) % total)), [total]);
  const decide = useCallback(async (item: ApprovalItem, decision: ApprovalDecision) => {
    setBusyKey(item.key);
    setFailure(null);
    try {
      await onDecide(item, decision);
    } catch (error) {
      setFailure({
        key: item.key,
        message: error instanceof Error && error.message ? error.message : DECIDE_FAILED_MESSAGE,
        carry: error instanceof ApprovalPartialError,
      });
    } finally {
      setBusyKey((current) => (current === item.key ? null : current));
    }
  }, [onDecide]);

  if (total === 0) return null;
  const item = items[at];
  return (
    <div aria-live="polite">
      <TrayCard
        item={item}
        index={at}
        total={total}
        busy={busyKey === item.key}
        error={failure && (failure.carry || failure.key === item.key) ? failure.message : null}
        onPrev={prev}
        onNext={next}
        onView={onView}
        onDecide={decide}
      />
    </div>
  );
}
