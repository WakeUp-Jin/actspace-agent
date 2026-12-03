import { Check, ChevronRight } from "lucide-react";
import type { HostView } from "../../connection/hosts-store";
import { Pressable } from "../../ui/Pressable";
import { hostDotTone, hostState } from "./host-status";

/** 服务器行（切换面板、设置）：当前的打勾，名字 + 等宽地址，右侧一项状态。连不上和已被移除的行变淡。 */
export function HostRow({ host, waiting, current = false, chevron = false, onClick }: { readonly host: HostView; readonly waiting: number; readonly current?: boolean; readonly chevron?: boolean; readonly onClick: () => void }) {
  const state = hostState(host, waiting);
  const dot = hostDotTone(host);
  return (
    <Pressable className="host-row inset-row flex" data-dim={state.dim || undefined} aria-current={current || undefined} onClick={onClick}>
      <span className="grid size-5 flex-none place-items-center text-text-main">{current ? <Check size={16} aria-hidden /> : <span aria-hidden className="status-dot" data-tone={dot} />}</span>
      <span className="host-row-main min-w-0 flex-1">
        <span className="host-row-name block">{host.name}</span>
        <span className="host-row-addr block">{host.address}</span>
      </span>
      <span className="host-row-state" data-tone={state.tone === "plain" ? undefined : state.tone}>{state.text}</span>
      {chevron ? <ChevronRight size={16} aria-hidden className="flex-none text-text-faint" /> : null}
    </Pressable>
  );
}
