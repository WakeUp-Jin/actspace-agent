import { ChevronRight, Server, ShieldHalf } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { navigate, useRoute } from "../../app/router";
import type { PendingApproval } from "../../connection/hosts-store";
import { useHosts, useHostsStore } from "../../connection/use-hosts";
import { sessionTitle } from "../../sessions/session-row-model";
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
  const [lingering, setLingering] = useState<PendingApproval | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const open = route.name === "session" ? route : null;
  const others = pendingApprovals.filter(entry => !(open && entry.hostId === open.hostId && entry.sessionId === open.sessionId));
  const visible = others.filter(entry => !dismissed.has(keyOf(entry)));
  const current = lingering ?? visible[0] ?? null;

  const onDecided = useCallback((entry: PendingApproval) => {
    setLingering(entry);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setLingering(null), LINGER_MS);
  }, []);
  if (!current) return null;
  const queued = visible.filter(entry => keyOf(entry) !== keyOf(current)).length;
  return (
    <SheetBody
      key={keyOf(current)}
      entry={current}
      queued={queued}
      onDecided={() => onDecided(current)}
      onClose={() => { setLingering(null); setDismissed(previous => new Set(previous).add(keyOf(current))); }}
    />
  );
}

function SheetBody({ entry, queued, onDecided, onClose }: { readonly entry: PendingApproval; readonly queued: number; readonly onDecided: () => void; readonly onClose: () => void }) {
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
      <ApprovalCard hostId={entry.hostId} hostName={entry.hostName} request={entry.request} variant="sheet" onDecided={onDecided} />
      {queued > 0 ? <p className="m-0 pt-3 text-center text-act-xs text-text-faint">还有 {queued} 个审批在排队</p> : null}
    </Sheet>
  );
}
