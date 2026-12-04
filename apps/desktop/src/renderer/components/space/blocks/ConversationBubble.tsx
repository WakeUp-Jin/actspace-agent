import { memo, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import type { SpaceMessageIndexEntry, SpaceParty } from "@actspace/shared";
import { IconButton } from "../../ui/IconButton";
import { Popover, PopoverAnchor, PopoverContent } from "../../ui/Popover";
import { PlainButton } from "../../ui/PlainButton";
import { COORD_TAB, partyKey, type TabKey } from "../model/space-selectors";
import { spaceStoreOf } from "../model/space-store-registry";
import { clockText } from "./clock-text";
import { PartyAvatar } from "./party";
import { useParties } from "./use-parties";
import { useSpaceSlice } from "./use-space-slice";

export const keyParty = (key: TabKey): SpaceParty => (key === COORD_TAB ? { kind: "coordinator" } : { kind: "agent", agentId: key });

/** 这两个人之间的信（Agent 之间的消息，不含结果通知和外部事件）。 */
export const isBetween = (entry: SpaceMessageIndexEntry, a: TabKey, b: TabKey): boolean => {
  if (entry.kind !== "agent") return false;
  const from = partyKey(entry.from);
  const to = entry.to.map(partyKey);
  return (from === a && to.includes(b)) || (from === b && to.includes(a));
};

const sameEntries = (x: readonly SpaceMessageIndexEntry[], y: readonly SpaceMessageIndexEntry[]): boolean => x.length === y.length && x.every((item, index) => item.id === y[index]?.id);

const Item = memo(function Item({ spaceId, entry, other }: { spaceId: string; entry: SpaceMessageIndexEntry; other: TabKey }) {
  const { parties } = useParties(spaceId, [entry.from, ...entry.to]);
  const [from, ...to] = parties;
  const also = to.filter((party) => !("key" in party && party.key === other));
  const alsoText = also.map((party) => ("name" in party ? party.name : "你")).join("、");
  return (
    <li className="flex flex-col gap-0.5 border-t border-line px-3 py-2 first:border-t-0">
      <div className="flex items-baseline gap-1.5 text-act-xxs text-text-faint">
        <span className="font-medium text-text-muted">{from && "name" in from ? from.name : "你"}</span>
        {alsoText ? <span className="min-w-0 truncate">同时发给 {alsoText}</span> : null}
        <span className="ml-auto shrink-0 tabular-nums">{clockText(entry.at)}</span>
      </div>
      <p className="text-act-sm leading-normal text-text-main [overflow-wrap:anywhere]">{entry.preview}</p>
    </li>
  );
});

function BubbleBody({ spaceId, a, b, onClose }: { spaceId: string; a: TabKey; b: TabKey; onClose: () => void }) {
  const { parties, spaceAvatar } = useParties(spaceId, [keyParty(a), keyParty(b)]);
  const entries = useSpaceSlice(spaceId, (model) => (model.messages.status === "ready" ? model.messages.value.filter((entry) => isBetween(entry, a, b)) : []), sameEntries);
  const more = useSpaceSlice(spaceId, (model) => ({ has: model.nextBefore !== undefined, loading: model.earlierLoading }), (x, y) => x.has === y.has && x.loading === y.loading);
  const list = useRef<HTMLUListElement>(null);
  const [pa, pb] = parties;
  const nameOf = (party: typeof pa) => (party && "name" in party ? party.name : "你");
  const loadEarlier = () => { if (more.has && !more.loading) void spaceStoreOf(spaceId).loadEarlier(); };
  return (
    <div className="flex w-[340px] max-w-full flex-col" data-conversation-bubble>
      <header className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="inline-flex shrink-0 items-center">
          {pa ? <PartyAvatar party={pa} size={22} spaceAvatar={spaceAvatar} /> : null}
          {pb ? <PartyAvatar party={pb} size={22} spaceAvatar={spaceAvatar} className="-ml-1.5 ring-2 ring-surface-raised" /> : null}
        </span>
        <span className="min-w-0 flex-1 truncate text-act-sm font-semibold text-text-main">{nameOf(pa)} 和 {nameOf(pb)}</span>
        <span className="shrink-0 text-act-xxs tabular-nums text-text-faint">{entries.length} 条</span>
        <IconButton label="关闭" tooltip={false} size="sm" onClick={onClose}><X size={13} aria-hidden="true" /></IconButton>
      </header>
      {entries.length === 0 ? (
        <p className="px-3 py-5 text-center text-act-xs text-text-faint">还没有往来。</p>
      ) : (
        <ul ref={list} className="max-h-80 overflow-y-auto" onScroll={(event) => { if (event.currentTarget.scrollTop < 8) loadEarlier(); }}>
          {more.has ? (
            <li className="px-3 py-1.5 text-center">
              <PlainButton className="text-act-xxs text-text-faint hover:text-text-main" onClick={loadEarlier} disabled={more.loading}>
                {more.loading ? "正在加载…" : "加载更早的"}
              </PlainButton>
            </li>
          ) : null}
          {entries.map((entry) => <Item key={entry.id} spaceId={spaceId} entry={entry} other={entry.from && partyKey(entry.from) === a ? b : a} />)}
        </ul>
      )}
      <p className="border-t border-line px-3 py-1.5 text-act-xxs text-text-faint">这里只显示预览，要看全文回到对话里展开那封信。</p>
    </div>
  );
}

/**
 * 往来气泡（规范第 7 节）：两个人之间的信，340px 悬浮卡。`children` 是锚点（点开它的那一行头像），点别处或 Esc 关。
 * 不开着时不挂内容，所以不会为每封信都订阅数据。
 */
export function ConversationBubble({ spaceId, a, b, open, onOpenChange, children }: {
  spaceId: string;
  a: TabKey;
  b: TabKey;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>{children}</PopoverAnchor>
      <PopoverContent align="start" className="w-auto p-0" aria-label="往来">
        <BubbleBody spaceId={spaceId} a={a} b={b} onClose={() => onOpenChange(false)} />
      </PopoverContent>
    </Popover>
  );
}
