import { Settings } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { navigate } from "../../app/router";
import { useHosts } from "../../connection/use-hosts";
import { seedSeen, useSeen } from "../../sessions/unread-store";
import { useSessionList } from "../../sessions/use-session-list";
import { Button } from "../../ui/Button";
import { HeaderButton, PageHeader } from "../../ui/PageHeader";
import { cx } from "../../ui/cx";
import { otherHostsWaiting } from "../hosts/host-status";
import { buildListRows, summarize } from "./list-model";
import { NewSessionBox } from "./NewSessionBox";
import { ServerChip } from "./ServerChip";
import { ServerSwitchSheet } from "./ServerSwitchSheet";
import { SessionRow } from "./SessionRow";
import type { HostView } from "../../connection/hosts-store";

function Summary({ waiting, running, done }: { readonly waiting: number; readonly running: number; readonly done: number }) {
  const parts = [
    waiting > 0 ? <span key="w" className="summary-pill">{waiting} 个等你</span> : null,
    running > 0 ? <span key="r"><b>{running}</b> 个运行中</span> : null,
    done > 0 ? <span key="d"><b>{done}</b> 个完成</span> : null,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <div className="summary-line mt-2.5">
      {parts.map((part, index) => <span key={index} className="inline-flex items-center gap-1.5">{index > 0 ? <span aria-hidden className="summary-sep">·</span> : null}{part}</span>)}
    </div>
  );
}

function HostBanner({ host }: { readonly host: HostView }) {
  if (host.status === "revoked" || host.status === "unauthenticated") {
    return (
      <div role="alert" className="banner" data-tone="bad">
        <span className="min-w-0 flex-1">{host.error ?? "这台设备已在服务器上被移除，重新配对后才能用"}</span>
        <Button variant="secondary" className="min-h-9 px-3 text-act-sm" onClick={() => navigate({ name: "connect" })}>重新配对</Button>
      </div>
    );
  }
  if (host.status !== "ready") return <div role="status" className="banner" data-tone="bad">已断开，正在重连…</div>;
  if (host.maintenance) return <div role="status" className="banner" data-tone="warn">服务器维护中，暂时不能发送</div>;
  return null;
}

/** 会话列表页：大标题 + 设置、服务器胶囊、汇总行；列表；底部新建输入框（前端规范 §6.1）。 */
export function SessionListPane({ selectedSessionId }: { readonly selectedSessionId: string | null }) {
  const state = useHosts();
  const host = state.hosts.find(item => item.hostId === state.activeHostId) ?? null;
  if (!host) return null;
  return <ListBody host={host} selectedSessionId={selectedSessionId} othersWaiting={otherHostsWaiting(state.pendingApprovals, host.hostId)} />;
}

function ListBody({ host, selectedSessionId, othersWaiting }: { readonly host: HostView; readonly selectedSessionId: string | null; readonly othersWaiting: number }) {
  const [switching, setSwitching] = useState(false);
  const { sessions } = useSessionList(host.hostId);
  const seen = useSeen(host.hostId);
  useEffect(() => { if (sessions) seedSeen(host.hostId, sessions); }, [host.hostId, sessions]);
  const rows = useMemo(() => buildListRows({ sessions: sessions ?? [], host, seen, openSessionId: selectedSessionId }), [sessions, host, seen, selectedSessionId]);
  const counts = summarize(rows);
  const hand = host.role === "hand";
  const offline = host.status !== "ready";
  return (
    <div className="page">
      <PageHeader large title="会话" right={<HeaderButton label="设置" onClick={() => navigate({ name: "settings" })}><Settings size={20} aria-hidden /></HeaderButton>}>
        <div className="flex min-w-0 flex-col items-start">
          <ServerChip host={host} othersWaiting={othersWaiting} onClick={() => setSwitching(true)} />
          <Summary {...counts} />
        </div>
      </PageHeader>
      <HostBanner host={host} />
      <div className={cx("page-scroll no-scrollbar", offline && "opacity-55")}>
        {hand ? (
          <p className="m-0 px-6 py-10 text-center text-act-md leading-relaxed text-text-muted">这台服务器还没配置模型，只能当桌面端的手用。在服务器上运行 <code className="inline-code">actspace-agent model add</code> 后就能在手机上用。</p>
        ) : null}
        {rows.map(row => <SessionRow key={row.item.sessionId} row={row} selected={row.item.sessionId === selectedSessionId} onOpen={() => navigate({ name: "session", hostId: host.hostId, sessionId: row.item.sessionId })} />)}
        {rows.length === 0 && !hand && sessions ? <p className="m-0 px-6 py-16 text-center text-act-md text-text-faint">还没有会话，在下面写一句话开始</p> : null}
      </div>
      {hand ? null : <NewSessionBox host={host} />}
      <ServerSwitchSheet open={switching} onOpenChange={setSwitching} />
    </div>
  );
}
