import { useState } from "react";
import { Check, ChevronRight } from "lucide-react";
import type { RemoteHandView } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { PlainButton } from "../../ui/PlainButton";
import { cn } from "../../ui/cn";
import { Switch } from "../../ui/Switch";
import { SETTING_ROWS_CLASS, SettingTag } from "../SettingsPrimitives";
import { RoleTag, ToolList } from "./HostServerRow";
import { modelSummary, toolCountLabel, type ConnectRoute } from "./host-copy";

/**
 * 「添加服务器」②连上之后的结果：一行「已连接」，下面手是两行（开关、工具数和「配置模型」），Agent 是模型名和「新建会话」。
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
        <Check size={14} aria-hidden="true" className="shrink-0 text-operational" />
        <span className="text-text-main">已连接</span>
        <span className="min-w-0 truncate font-medium text-text-main">{name}</span>
        <RoleTag role={role} />
        <SettingTag>{route === "ssh" ? "SSH" : "直连"}</SettingTag>
        {role === "agent" && view ? <span className="font-mono text-act-xs text-text-muted">{modelSummary(view)}</span> : null}
      </div>
      {role === "hand" && view ? (
        <div className={SETTING_ROWS_CLASS}>
          <div className="flex min-h-10 items-center gap-2 py-1.5">
            <span className="flex-1 text-act-sm text-text-main">给本机会话使用</span>
            <Switch checked={view.enabled} disabled={busy} ariaLabel="给本机会话使用" onChange={(next) => onToggleEnabled(view.connectionId, next)} />
          </div>
          <div className="flex min-h-10 items-center gap-2 py-1.5">
            {view.toolsState === "ready" && view.tools.length > 0 ? (
              <PlainButton
                aria-expanded={toolsOpen}
                onClick={() => setToolsOpen((value) => !value)}
                className="-mx-1 inline-flex items-center gap-0.5 rounded-act-xs px-1 text-act-xs text-text-muted transition-colors duration-(--motion-fast) hover:bg-hover-overlay hover:text-text-main"
              >
                {toolCountLabel(view.tools.length)}
                <ChevronRight size={12} aria-hidden="true" className={cn("transition-transform duration-(--motion-base)", toolsOpen ? "-rotate-90" : "rotate-90")} />
              </PlainButton>
            ) : null}
            <span className="flex-1" />
            {view.canSetModel ? <Button variant="secondary" onClick={onConfigureModel}>配置模型</Button> : null}
          </div>
          {toolsOpen ? <ToolList view={view} className="border-t-0 pb-3" /> : null}
        </div>
      ) : role === "agent" ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={onCreateSession}>新建会话</Button>
        </div>
      ) : null}
    </div>
  );
}
