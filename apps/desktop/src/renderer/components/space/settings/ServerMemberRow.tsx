import { useEffect, useState } from "react";
import { setSpaceServerMode } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Toggle } from "../../settings/SettingsPrimitives";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { isDefaultServerMember } from "../model/remote-member";
import { ServerTag } from "../roster/ServerTag";
import { serverModeOf, useServerMemberView } from "../roster/server-agent";
import { notifySpace } from "../toast/space-toast";
import type { MemberRowProps } from "./MemberRow";

/**
 * 设置 › 成员里服务器成员的一行（界面规范第 23 节）：模型下拉的位置放「当 Agent」开关，后面是「移出」。
 * 开关只在服务器的默认 Agent 成员（`address.agentId` 是 `agt_main`）那一行画，同一台服务器上别的实例没有开关。
 * 开着是 Worker Agent，关掉是手；改了就存，toast「已保存」。没配模型的服务器和已移除的服务器开关置灰。
 */
export function ServerMemberRow({ member, spaceId, onRemove }: MemberRowProps) {
  const view = useServerMemberView(member);
  // 点下去先按新值显示，存失败再退回；服务器推回成员列表后以它为准。
  const [override, setOverride] = useState<"agent" | "hand" | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (override !== null && member.serverMode === override) setOverride(null); }, [override, member.serverMode]);
  const mode = override ?? serverModeOf(member, view);
  const locked = view.role === "hand" || view.state === "removed" || saving;

  const change = (next: boolean) => {
    const target = next ? "agent" : "hand";
    setOverride(target);
    setSaving(true);
    setSpaceServerMode(spaceId, member.agentId, target).then(
      () => { notifySpace("已保存"); setSaving(false); },
      (failure: unknown) => { setOverride(null); setSaving(false); notifySpace(describeFailure(failure, "没改成，请稍后重试。")); },
    );
  };

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-3" data-server-member={member.agentId}>
      <div className="flex min-w-0 flex-1 basis-[220px] items-center gap-3">
        <AgentAvatar id={member.agentId} avatar={member.avatar} size={22} off={view.state !== "connected"} />
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-act-sm font-medium text-text-main">
          <span className="min-w-0 truncate">{member.name}</span>
          <ServerTag />
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-3 max-[600px]:w-full">
        {isDefaultServerMember(member) ? (
          <span className="flex items-center gap-2 text-act-sm text-text-muted">
            <span aria-hidden="true" className="whitespace-nowrap">当 Agent</span>
            <Toggle checked={mode === "agent"} disabled={locked} ariaLabel={`${member.name} 当 Agent`} onChange={change} />
          </span>
        ) : null}
        <Button variant="secondary" size="sm" aria-label={`移出「${member.name}」`} onClick={() => onRemove(member)}>移出</Button>
      </div>
    </li>
  );
}
