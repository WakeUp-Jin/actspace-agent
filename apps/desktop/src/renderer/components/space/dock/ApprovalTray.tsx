import { memo, useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "../../ui/Button";
import { IconButton } from "../../ui/IconButton";
import { AgentAvatar, SpaceAvatar } from "../avatar/AgentAvatar";
import { COORD_TAB } from "../model/space-selectors";
import type { ApprovalDecision, ApprovalItem } from "./use-approval-queue";

// 审批托盘：输入区上方的一张琥珀色卡片，一次处理一个。正在看的成员的审批已经在眼前，由调用方先去掉，不进托盘。
const TRAY_CLASS =
  "mx-auto flex w-[min(calc(100%_-_var(--conversation-inline-padding)_*_2),var(--conversation-content-width))] items-center gap-2.5 rounded-act-lg border border-warning/25 bg-warning-soft py-2.5 pr-3 pl-3 max-[600px]:w-[calc(100%_-_36px)]";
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
  const command = item.approval.command;
  const detail = command ?? item.approval.summary;
  // 说明占一行（太长才截断）；命令和摘要完整显示，窄屏自动换行，太长时在框里上下滚动，不用截成一小段。
  // 文字列有最小宽度：放不下「头像 + 文字 + 按钮」时按钮整排掉到下一行靠右，文字不被挤成三行。
  return (
    <div className={`${TRAY_CLASS} flex-wrap`} role="group" aria-label="待你决定的命令">
      <TrayAvatar item={item} />
      <div className="min-w-56 flex-1">
        <div className="truncate text-act-sm font-medium text-text-main" data-tray-title>{item.agentName} {command ? "想运行一条命令" : "有一个操作等你决定"}</div>
        <div className={`max-h-20 overflow-y-auto text-act-xs break-all whitespace-pre-wrap text-text-muted ${command ? "font-mono" : ""}`} data-tray-detail>{detail}</div>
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
        <Button variant="secondary" size="xs" disabled={busy} onClick={() => onDecide(item, "reject")}>拒绝</Button>
        <Button variant="primary" size="xs" disabled={busy} onClick={() => onDecide(item, "approve")}>{command ? "运行" : "允许"}</Button>
      </div>
    </div>
  );
});

export function ApprovalTray({ items, onView, onDecide }: ApprovalTrayProps): JSX.Element | null {
  const [index, setIndex] = useState(0);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const total = items.length;
  const at = Math.min(index, Math.max(total - 1, 0));
  useEffect(() => { if (index !== at) setIndex(at); }, [index, at]);

  const prev = useCallback(() => setIndex((value) => (total === 0 ? 0 : (value - 1 + total) % total)), [total]);
  const next = useCallback(() => setIndex((value) => (total === 0 ? 0 : (value + 1) % total)), [total]);
  const decide = useCallback(async (item: ApprovalItem, decision: ApprovalDecision) => {
    setBusyKey(item.key);
    setFailure(null);
    try {
      await onDecide(item, decision);
    } catch (error) {
      setFailure({ key: item.key, message: error instanceof Error && error.message ? error.message : "没有处理成功，请稍后再试。" });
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
        error={failure?.key === item.key ? failure.message : null}
        onPrev={prev}
        onNext={next}
        onView={onView}
        onDecide={decide}
      />
    </div>
  );
}
