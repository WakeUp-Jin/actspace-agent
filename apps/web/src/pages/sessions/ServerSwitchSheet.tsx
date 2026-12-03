import { Plus } from "lucide-react";
import type { CSSProperties } from "react";
import { navigate } from "../../app/router";
import { useHosts, useHostsStore } from "../../connection/use-hosts";
import { Pressable } from "../../ui/Pressable";
import { Sheet } from "../../ui/Sheet";
import { HostRow } from "../hosts/HostRow";
import { waitingCount } from "../hosts/host-status";

/** 服务器切换面板（前端规范 §6.4）：每台一行，点别的服务器切换当前，最下面添加服务器。 */
export function ServerSwitchSheet({ open, onOpenChange }: { readonly open: boolean; readonly onOpenChange: (open: boolean) => void }) {
  const store = useHostsStore();
  const state = useHosts();
  const close = () => onOpenChange(false);
  const pick = (hostId: string) => {
    const host = state.hosts.find(item => item.hostId === hostId);
    if (!host) return;
    if (host.status === "failed") { store.reconnect(hostId); return; }
    if (host.status === "revoked" || host.status === "unauthenticated") { close(); navigate({ name: "server", hostId }); return; }
    store.setActive(hostId);
    close();
    navigate({ name: "home" });
  };
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="服务器" action={<Pressable className="hit inline-flex h-9 w-auto items-center px-2 text-act-md text-text-muted" onClick={() => { close(); navigate({ name: "settings" }); }}>管理</Pressable>}>
      <div className="inset-group" style={{ "--row-inset": "42px" } as CSSProperties}>
        {state.hosts.map(host => <HostRow key={host.hostId} host={host} waiting={waitingCount(state.pendingApprovals, host.hostId)} current={host.hostId === state.activeHostId} onClick={() => pick(host.hostId)} />)}
      </div>
      <Pressable className="mt-3 flex min-h-11 items-center gap-2 rounded-act-md px-2 text-act-base text-text-muted" onClick={() => { close(); navigate({ name: "connect" }); }}><Plus size={16} aria-hidden />添加服务器</Pressable>
    </Sheet>
  );
}
