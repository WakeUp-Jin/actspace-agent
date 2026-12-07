import { useId, useState } from "react";
import { ChevronRight, Hand } from "lucide-react";
import type { HostConnection } from "@actspace/shared/host-protocol";
import type { RemoteHandView } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { PlainButton } from "../../ui/PlainButton";
import { cn } from "../../ui/cn";
import { RunTargetDot, hostStateTone } from "../../composer/RunLocationMenu";
import { Toggle } from "../SettingsPrimitives";
import { HostModelEditor } from "./HostModelEditor";
import { useHostModelChange } from "./use-host-model-change";
import { HOST_STATE_NAMES, TOOLS_FOOTNOTE, TOOL_STATUS_MARKER, connectionError, hostAddress, modelSummary, roleLabel, toolCountLabel } from "./host-copy";

export type HostServerRowProps = {
  host: HostConnection;
  /** 这个连接的手 / Agent 视图；还没读到时为 undefined。 */
  view: RemoteHandView | undefined;
  busy: boolean;
  onToggleEnabled: (connectionId: string, enabled: boolean) => void;
  onReconnect: (hostId: string) => void;
  onRemove: (hostId: string) => void;
  /** 改完服务器的模型之后：刷新服务器和手 / Agent 列表。 */
  onModelChanged: () => Promise<unknown> | void;
};

const TAG_BASE = "inline-flex h-[18px] shrink-0 items-center gap-1 rounded-act-pill px-2 text-act-xxs font-medium leading-none whitespace-nowrap";

/** 名字后面的角色标签：手（蓝）/ Agent（绿）。 */
export function RoleTag({ role }: { role: RemoteHandView["role"] }) {
  const label = roleLabel(role);
  if (!label) return null;
  return (
    <span className={cn(TAG_BASE, role === "hand" ? "bg-info-soft text-on-info" : "bg-operational-soft text-operational")}>
      {role === "hand" ? <Hand size={11} aria-hidden="true" /> : null}
      {label}
    </span>
  );
}

function ToolList({ view }: { view: RemoteHandView }) {
  return (
    <div className="px-4 pb-3">
      <ul className="grid grid-cols-2 gap-x-5 gap-y-0.5 rounded-act-md bg-surface-subtle px-2.5 py-2 max-[600px]:grid-cols-1" aria-label="工具清单">
        {view.tools.map((tool) => {
          const marker = tool.status === "ok" ? null : TOOL_STATUS_MARKER[tool.status];
          return (
            <li key={tool.name} className="flex min-w-0 items-baseline gap-2 text-act-xs">
              <code className={cn("min-w-0 truncate font-mono", marker ? "text-text-subtle" : "text-text-muted")} title={tool.name}>{tool.name}</code>
              {marker ? <span className="ml-auto shrink-0 whitespace-nowrap text-text-subtle" title={marker.title}>{marker.label}</span> : null}
            </li>
          );
        })}
      </ul>
      <p className="mt-2 px-0.5 text-act-xs leading-relaxed text-text-faint">{TOOLS_FOOTNOTE}</p>
    </div>
  );
}

/** 手这一行的次要信息：工具数（可展开）或读取状态。 */
function HandToolsLink({ view, open, controls, onToggle }: { view: RemoteHandView; open: boolean; controls: string; onToggle: () => void }) {
  if (view.toolsState === "loading") return <span>正在读取工具</span>;
  if (view.toolsState === "error") return <span className="text-on-danger">工具清单读取失败</span>;
  if (view.toolsState === "none" || view.tools.length === 0) return null;
  return (
    <PlainButton
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className="inline-flex items-center gap-0.5 rounded-act-xs px-1 text-act-xs text-text-muted transition-colors hover:bg-hover-overlay hover:text-text-main"
    >
      {toolCountLabel(view.tools.length)}
      <ChevronRight size={12} aria-hidden="true" className={cn("transition-transform duration-(--motion-base)", open ? "-rotate-90" : "rotate-90")} />
    </PlainButton>
  );
}

/** 设置页「Agent 服务器」列表里的一行：状态点、名字 + 手 / Agent 标签、副行、开关、移除 / 重新连接。 */
export function HostServerRow({ host, view, busy, onToggleEnabled, onReconnect, onRemove, onModelChanged }: HostServerRowProps) {
  const [open, setOpen] = useState(false);
  const toolsId = useId();
  const connected = host.state === "connected";
  const change = useHostModelChange({ hostId: host.hostId, connectionId: host.id, connected, onCompleted: onModelChanged });
  const restarting = change.restarting;
  const modelButton = view?.canSetModel === true && (connected || change.open) ? (view.role === "agent" ? "更换模型" : "配置模型") : null;
  const role = view?.role ?? null;
  const models = role === "agent" && view ? modelSummary(view) : null;
  const switchLabel = role === "hand" ? "给本机会话使用" : role === "agent" ? "同时当作手" : null;
  const showTools = role === "hand" && view !== undefined && open && view.toolsState === "ready" && view.tools.length > 0;
  return (
    <div role="listitem" aria-label={host.name}>
      <div className={cn("flex min-h-[52px] flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5", !connected && "[&_[data-dim]]:opacity-60")}>
        <RunTargetDot tone={restarting ? "pending" : hostStateTone(host.state)} />
        <div className="min-w-0 flex-1 basis-48">
          <div data-dim className="flex min-w-0 items-center gap-2 text-act-sm font-medium leading-snug text-text-main">
            <span className="min-w-0 truncate" title={host.name}>{host.name}</span>
            <RoleTag role={role} />
          </div>
          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1 text-act-xs leading-relaxed text-text-faint">
            <span data-dim className="min-w-0 truncate font-mono" title={hostAddress(host)}>{hostAddress(host)}</span>
            <span data-dim className="whitespace-nowrap">· {restarting ? "重启中" : HOST_STATE_NAMES[host.state]}</span>
            {connected && role === "hand" && view ? <><span aria-hidden="true">·</span><HandToolsLink view={view} open={open} controls={toolsId} onToggle={() => setOpen((value) => !value)} /></> : null}
            {connected && models ? <span className="whitespace-nowrap">· {models}</span> : null}
          </div>
        </div>
        {connected && view && switchLabel ? (
          <div className="flex shrink-0 items-center gap-2 text-act-sm text-text-muted">
            <span aria-hidden="true" className="whitespace-nowrap">{switchLabel}</span>
            <Toggle checked={view.enabled} disabled={busy} ariaLabel={switchLabel} onChange={(next) => onToggleEnabled(view.connectionId, next)} />
          </div>
        ) : null}
        <div className="flex shrink-0 items-center gap-1.5">
          {modelButton ? <Button variant="secondary" aria-expanded={change.open} disabled={busy || change.phase === "applying"} onClick={change.toggle}>{modelButton}</Button> : null}
          {!connected && !restarting && change.failure?.code !== "not-reconnected" ? <Button disabled={busy || host.state === "connecting"} onClick={() => onReconnect(host.id)}>重新连接</Button> : null}
          <Button variant="ghost" disabled={busy} onClick={() => onRemove(host.id)}>移除</Button>
        </div>
      </div>
      {change.open && view ? <HostModelEditor host={host} view={view} change={change} /> : null}
      {host.error && !restarting ? <p className="px-4 pb-2.5 text-act-xs text-on-danger" role="status">{connectionError(host.error)}</p> : null}
      <div id={toolsId} role="region" aria-label={`${host.name} 的工具清单`} hidden={!showTools}>
        {showTools && view ? <ToolList view={view} /> : null}
      </div>
    </div>
  );
}
