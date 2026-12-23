import { ChevronRight, Server, ShieldHalf } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { navigate, useRoute } from "../../app/router";
import type { PendingApproval } from "../../connection/hosts-store";
import { useHosts, useHostsStore } from "../../connection/use-hosts";
import { sessionTitle } from "../../sessions/session-row-model";
import type { DecisionState } from "../../sessions/use-approval-decision";
import { useSessionList } from "../../sessions/use-session-list";
import { Pressable } from "../../ui/Pressable";
import { Sheet } from "../../ui/Sheet";
import { ApprovalCard } from "./ApprovalCard";

const LINGER_MS = 900;
const keyOf = (entry: PendingApproval) => JSON.stringify([entry.hostId, entry.request.requestId]);

/**
 * 底部审批面板（前端规范 §7 (c)）：任何一台服务器上、不是当前打开会话的审批从底部弹出，一次一个，按请求时间先后。
 * 可以关掉（审批不消失，列表和服务器胶囊上仍显示等你）；有新的审批进来时再弹出。
 */
export function ApprovalSheetHost() {
  const { pendingApprovals } = useHosts();
  const route = useRoute();
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [pinned, setPinned] = useState<PendingApproval | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const open = route.name === "session" ? route : null;
  const others = pendingApprovals.filter(entry => !(open && entry.hostId === open.hostId && entry.sessionId === open.sessionId));
  // 收起的是本批提醒。新审批到达后重新展示全部待办，保留先后顺序和排队数量。
  const showQueue = others.some(entry => !dismissed.has(keyOf(entry)));
  const current = pinned ?? (showQueue ? others[0] : null);

  // Host 事件可能先于 RPC 回包移除请求。提交到显示结果期间保留同一张卡，避免误点下一项。
  const onDecisionStatus = useCallback((status: DecisionState["status"]) => {
    clearTimeout(timer.current);
    setPinned(status === "idle" ? null : current);
    if (status === "done") timer.current = setTimeout(() => setPinned(null), LINGER_MS);
  }, [current]);
  if (!current) return null;
  const queued = others.filter(entry => keyOf(entry) !== keyOf(current)).length;
  return (
    <SheetBody
      key={keyOf(current)}
      entry={current}
      queued={queued}
      onDecisionStatus={onDecisionStatus}
      onClose={() => { setPinned(null); setDismissed(new Set(others.map(keyOf))); }}
    />
  );
}

function SheetBody({ entry, queued, onDecisionStatus, onClose }: { readonly entry: PendingApproval; readonly queued: number; readonly onDecisionStatus: (status: DecisionState["status"]) => void; readonly onClose: () => void }) {
  const store = useHostsStore();
  const { sessions } = useSessionList(entry.hostId);
  const item = sessions?.find(session => session.sessionId === entry.sessionId);
  const title = item ? sessionTitle(item) : "新会话";
  const go = () => {
    store.setActive(entry.hostId);
    navigate({ name: "session", hostId: entry.hostId, sessionId: entry.sessionId });
    onClose();
  };
  return (
    <Sheet
      open
      onOpenChange={next => { if (!next) onClose(); }}
      title={<span className="flex items-center gap-2"><ShieldHalf size={18} aria-hidden className="approval-shield flex-none" />另一个会话在等你审批</span>}
      action={<Pressable className="hit inline-flex h-9 w-auto flex-none items-center gap-0.5 px-1 text-act-md text-text-muted" onClick={go}>去会话<ChevronRight size={16} aria-hidden /></Pressable>}
    >
      <div className="flex min-w-0 items-center gap-2 pb-3 text-act-sm text-text-muted">
        <span className="approval-host-tag flex-none"><Server size={12} aria-hidden /><span className="truncate">{entry.hostName}</span></span>
        <span className="min-w-0 truncate">{title}</span>
      </div>
      <ApprovalCard hostId={entry.hostId} hostName={entry.hostName} request={entry.request} variant="sheet" onDecisionStatus={onDecisionStatus} />
      {queued > 0 ? <p className="m-0 pt-3 text-center text-act-xs text-text-faint">还有 {queued} 个审批在排队</p> : null}
    </Sheet>
  );
}
