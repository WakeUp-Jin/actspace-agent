import { ChevronDown } from "lucide-react";
import type { HostView } from "../../connection/hosts-store";
import { ChipButton } from "../../ui/ChipButton";
import { hostDotTone } from "../hosts/host-status";

/** 服务器胶囊：状态点 + 当前服务器名 + 向下箭头；其他服务器有等审批的会话时多一段琥珀色「另 N 台等你」。 */
export function ServerChip({ host, othersWaiting, onClick }: { readonly host: HostView; readonly othersWaiting: number; readonly onClick: () => void }) {
  return (
    <ChipButton aria-label="切换服务器" onClick={onClick}>
      <span aria-hidden className="status-dot" data-tone={hostDotTone(host)} />
      <span className="host-chip-name">{host.name}</span>
      <ChevronDown size={14} aria-hidden className="flex-none text-text-faint" />
      {othersWaiting > 0 ? <span className="host-chip-more">另 {othersWaiting} 台等你</span> : null}
    </ChipButton>
  );
}
