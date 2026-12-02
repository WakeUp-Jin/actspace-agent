import { ChevronLeft } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { goBack, navigate } from "../../app/router";
import { useHost, useHosts, useHostsStore } from "../../connection/use-hosts";
import { defaultDeviceName } from "../../connection/saved-hosts";
import { Button } from "../../ui/Button";
import { HeaderButton, PageHeader } from "../../ui/PageHeader";
import { Pressable } from "../../ui/Pressable";
import { revokedMessage } from "../connect/connect-errors";
import { hostState, waitingCount } from "../hosts/host-status";

function Line({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="inset-row flex min-h-12 items-center gap-3 px-3.5 text-act-base">
      <span className="flex-none">{label}</span>
      <span className="ml-auto flex min-w-0 items-center justify-end gap-1.5 truncate text-act-md text-text-faint">{children}</span>
    </div>
  );
}

function formatPaired(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("zh-CN", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

/** 服务器详情（规范 §6.5）：改名、地址、本设备名、状态、配对时间；被移除的可以原地重新配对；底部「断开并移除」在页面里二次确认。 */
export function ServerPage({ hostId }: { readonly hostId: string }) {
  const store = useHostsStore();
  const host = useHost(hostId);
  const { pendingApprovals } = useHosts();
  const hostName = host?.name ?? "";
  const [name, setName] = useState(hostName);
  const [confirming, setConfirming] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setName(hostName); }, [hostName]);
  useEffect(() => { if (!host) navigate({ name: "settings" }, { replace: true }); }, [host]);
  if (!host) return null;

  const state = hostState(host, waitingCount(pendingApprovals, hostId));
  const lost = revokedMessage(host.status);
  const commitName = () => {
    const trimmed = name.trim();
    if (trimmed && trimmed !== host.name) store.rename(hostId, trimmed); else setName(host.name);
  };
  const remove = () => { store.remove(hostId); navigate({ name: "settings" }, { replace: true }); };
  const repair = async () => {
    if (busy) return;
    if (!code.trim()) return setError("请填写配对码");
    setBusy(true); setError(null);
    try { await store.pair({ address: host.address, code }, host.deviceName || defaultDeviceName()); setCode(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "配对失败"); }
    finally { setBusy(false); }
  };

  return (
    <div className="page">
      <PageHeader title={host.name} left={<HeaderButton label="返回" onClick={goBack}><ChevronLeft size={22} aria-hidden /></HeaderButton>} />
      <div className="page-scroll no-scrollbar">
        <div className="mx-auto max-w-[560px] px-4 pb-[calc(env(safe-area-inset-bottom)+32px)] pt-5">
          {lost ? (
            <div role="alert" className="mb-5 rounded-act-lg bg-warning-soft px-3.5 py-3 text-act-md text-on-warning">
              <p className="m-0">{lost}</p>
              <label htmlFor="repair-code" className="mt-3 block text-act-xs font-medium">在服务器上运行 <code className="inline-code">actspace-agent pair</code> 获取新的配对码</label>
              <div className="mt-1.5 flex items-center gap-2">
                <input id="repair-code" value={code} onChange={event => { setCode(event.target.value); setError(null); }} placeholder="XXXX-XXXX" autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} className="connect-field mt-0 min-w-0 flex-1 font-mono uppercase" />
                <Button variant="primary" busy={busy} onClick={() => void repair()}>重新配对</Button>
              </div>
              {error ? <p role="alert" className="m-0 mt-2 text-act-sm text-danger">{error}</p> : null}
            </div>
          ) : null}
          <div className="inset-group">
            <div className="inset-row flex min-h-12 items-center gap-3 px-3.5 text-act-base">
              <label htmlFor="server-name" className="flex-none">名字</label>
              <input id="server-name" value={name} onChange={event => setName(event.target.value)} onBlur={commitName} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} maxLength={64} className="min-w-0 flex-1 bg-transparent text-right text-act-md text-text-main outline-none" />
            </div>
            <Line label="地址"><span className="truncate font-mono text-act-sm">{host.address}</span></Line>
            <Line label="本设备名"><span className="truncate">{host.deviceName || "—"}</span></Line>
            <Line label="状态"><span className="status-dot" data-tone={host.status === "ready" ? "ok" : host.status === "connecting" || host.status === "reconnecting" ? undefined : "bad"} aria-hidden />{state.text}</Line>
            <Line label="配对时间"><span className="tabular-nums">{formatPaired(host.pairedAt)}</span></Line>
          </div>
          <div className="mt-6">
            {confirming ? (
              <div className="rounded-act-lg border border-line bg-surface p-3.5">
                <p className="m-0 text-act-md leading-relaxed text-text-main">移除后这个网页不再连这台服务器。服务器上的设备记录要用 <code className="inline-code">actspace-agent revoke</code> 删除。</p>
                <div className="mt-3 flex justify-end gap-2">
                  <Button variant="secondary" onClick={() => setConfirming(false)}>取消</Button>
                  <Button variant="danger" onClick={remove}>移除</Button>
                </div>
              </div>
            ) : (
              <Pressable onClick={() => setConfirming(true)} className="inset-group flex min-h-12 items-center justify-center text-act-base font-medium text-danger">断开并移除</Pressable>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
