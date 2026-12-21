import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { RemoteHandView } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { PlainButton } from "../../ui/PlainButton";
import { cn } from "../../ui/cn";
import { Switch } from "../../ui/Switch";
import { SettingTag } from "../SettingsPrimitives";
import { RoleTag, ToolList } from "./HostServerRow";
import { modelSummary, toolCountLabel, type ConnectRoute } from "./host-copy";

/**
 * 「添加服务器」②连上之后的结果块：手显示开关、工具数和「配置模型」；Agent 显示模型名和「新建会话」。
 * 开关和列表里那一行用的是同一个 `onToggleEnabled`。
 */
export function ConnectedResult({ name, route, view, busy, onToggleEnabled, onConfigureModel, onCreateSession }: {
  name: string;
  route: ConnectRoute;
  view: RemoteHandView | undefined;
  busy: boolean;
  onToggleEnabled: (connectionId: string, enabled: boolean) => void;
  /** 收起加面板、展开列表里这台服务器的模型编辑区。 */
  onConfigureModel: () => void;
  /** 关闭设置、新建一个运行位置是这台服务器的会话。 */
  onCreateSession: () => void;
}) {
  const [toolsOpen, setToolsOpen] = useState(false);
  const role = view?.role ?? null;
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-act-sm">
        <span className="font-semibold text-operational">已连接</span>
        <b className="min-w-0 truncate font-semibold text-text-main">{name}</b>
        <RoleTag role={role} />
        <SettingTag>{route === "ssh" ? "SSH" : "直连"}</SettingTag>
        {role === "agent" && view ? <span className="font-mono text-act-xs text-text-muted">{modelSummary(view)}</span> : null}
      </div>
      {role === "hand" && view ? (
        <div className="divide-y divide-line/60 overflow-hidden rounded-act-md border border-line bg-surface">
          <div className="flex min-h-11 items-center gap-2 px-3 py-2">
            <span className="flex-1 text-act-sm text-text-muted">给本机会话使用</span>
            <Switch checked={view.enabled} disabled={busy} ariaLabel="给本机会话使用" onChange={(next) => onToggleEnabled(view.connectionId, next)} />
          </div>
          <div className="flex min-h-11 items-center gap-2 px-3 py-2">
            {view.toolsState === "ready" && view.tools.length > 0 ? (
              <PlainButton
                aria-expanded={toolsOpen}
                onClick={() => setToolsOpen((value) => !value)}
                className="inline-flex items-center gap-0.5 rounded-act-xs px-1 text-act-xs text-text-muted transition-colors hover:bg-hover-overlay hover:text-text-main"
              >
                {toolCountLabel(view.tools.length)}
                <ChevronRight size={12} aria-hidden="true" className={cn("transition-transform duration-(--motion-base)", toolsOpen ? "-rotate-90" : "rotate-90")} />
              </PlainButton>
            ) : null}
            <span className="flex-1" />
            {view.canSetModel ? <Button variant="secondary" onClick={onConfigureModel}>配置模型</Button> : null}
          </div>
          {toolsOpen ? <div className="px-3 pb-3"><ToolList view={view} /></div> : null}
        </div>
      ) : role === "agent" ? (
        <div className="flex flex-wrap items-center justify-end gap-3 rounded-act-md border border-line bg-surface px-3 py-2.5">
          <Button variant="primary" onClick={onCreateSession}>新建会话</Button>
        </div>
      ) : null}
    </div>
  );
}
