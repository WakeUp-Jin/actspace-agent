import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { hostsApi } from "../../api/hosts";
import { hostDirectory, useHostDirectory } from "../../target/host-directory";
import { handDirectory, useHandViews } from "../../target/hand-directory";
import { cn } from "../ui/cn";
import { PlainButton } from "../ui/PlainButton";
import { PageShell, SettingGroup } from "./SettingsPrimitives";
import { AddServerPanel } from "./hosts/AddServerPanel";
import { HostServerRow } from "./hosts/HostServerRow";
import { connectionError } from "./hosts/host-copy";

// 设置 › Agent 服务器：一个列表，名字后面跟「手」或「Agent」。设计见 agent-core-seed-and-hand.md 第 12 节、front-设置页规范 §9。

export function HostConnectionsSettings() {
  const hosts = useHostDirectory((snapshot) => snapshot.hosts);
  const loaded = useHostDirectory((snapshot) => snapshot.loaded);
  const listError = useHostDirectory((snapshot) => snapshot.listError);
  const views = useHandViews();
  const viewByConnection = useMemo(() => new Map(views.map((view) => [view.connectionId, view])), [views]);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 没有任何服务器时直接展开添加流程。
  const showAdd = adding || (loaded && hosts.length === 0);

  const perform = async (operation: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await operation(); await Promise.all([hostDirectory.refresh(), handDirectory.refresh()]); }
    catch (failure) { setError(connectionError(failure)); }
    finally { setBusy(false); }
  };

  return (
    <PageShell title="Agent 服务器">
      <SettingGroup>
        <div role="list" className="divide-y divide-line/60">
          {hosts.map((host) => (
            <HostServerRow
              key={host.id}
              host={host}
              view={viewByConnection.get(host.id)}
              busy={busy}
              onToggleEnabled={(connectionId, enabled) => void perform(() => hostsApi.setHandEnabled({ connectionId, enabled }))}
              onReconnect={(id) => void perform(() => hostsApi.reconnect(id))}
              onRemove={(id) => void perform(() => hostsApi.remove(id))}
              onModelChanged={() => Promise.all([hostDirectory.refresh(), handDirectory.refresh()])}
            />
          ))}
        </div>
        {error ? <p role="alert" className="px-4 py-2.5 text-act-sm text-on-danger">{error}</p> : null}
        {!showAdd && listError ? <p role="alert" className="px-4 py-2.5 text-act-sm text-on-danger">{connectionError(listError)}</p> : null}
        {showAdd ? (
          <AddServerPanel onAdded={async () => { await Promise.all([hostDirectory.refresh(), handDirectory.refresh()]); }} viewOf={(id) => viewByConnection.get(id)} listError={listError} />
        ) : (
          <PlainButton
            onClick={() => setAdding(true)}
            className={cn("flex min-h-11 w-full items-center gap-2 px-4 text-act-sm text-text-muted transition-colors hover:bg-hover-overlay hover:text-text-main")}
          >
            <Plus size={14} aria-hidden="true" />
            添加服务器
          </PlainButton>
        )}
      </SettingGroup>
    </PageShell>
  );
}
