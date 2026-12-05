import { memo, useCallback, useState } from "react";
import type { SpaceMessageIndexEntry } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { bubblePair, type TabKey } from "../model/space-selectors";
import { ConversationBubble } from "./ConversationBubble";
import { clockText } from "./clock-text";
import { EventShell } from "./event-shell";
import { PartyAvatar } from "./party";
import { ROW_HEAD_CLASS, ROW_LINK_CLASS, ROW_SHELL_CLASS, ROW_TIME_CLASS, RowBody, RowChevron, RowFoot, RowText, previewText } from "./stream-row";
import { useEventHighlight } from "./use-event-highlight";
import { useParties } from "./use-parties";

const MAX_TO = 3;

/** 「发给 X」：多人写「发给 N 人」。 */
export function sentLabel(names: readonly string[]): string {
  return names.length > 1 ? `发给 ${names.length} 人` : `发给 ${names[0] ?? "你"}`;
}

/**
 * 发出的信行（设计规范 4.2）：当前标签的 Agent 发出去的信。发信人和收信人的头像叠在一起、淡色「发给 X」、正文一行、时间。
 * 点行平铺正文和「看和 X 的往来」；发出去的信这一页里拿不到全文，写流水里的预览。
 */
export const SentMailRow = memo(function SentMailRow({ entry, eventKey, spaceId, tabKey }: { entry: SpaceMessageIndexEntry; eventKey: string; spaceId: string; tabKey: TabKey }) {
  const [open, setOpen] = useState(false);
  const [bubble, setBubble] = useState(false);
  const expand = useCallback(() => setOpen(true), []);
  const lit = useEventHighlight(spaceId, eventKey, expand);
  const { parties, spaceAvatar } = useParties(spaceId, [entry.from, ...entry.to]);
  const [from, ...to] = parties;
  const pair = bubblePair(entry, tabKey);
  if (!from) return null;
  const names = to.map((party) => ("name" in party ? party.name : "你"));
  const counterpart = pair ? to.find((party) => "key" in party && party.key === pair[1]) : undefined;
  return (
    <EventShell eventKey={eventKey} lit={lit} label="发出的信" className={ROW_SHELL_CLASS}>
      <PlainButton className={ROW_HEAD_CLASS} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="inline-flex shrink-0 items-center">
          <PartyAvatar party={from} size={18} spaceAvatar={spaceAvatar} />
          {to.slice(0, MAX_TO).map((party, index) => (
            <PartyAvatar key={index} party={party} size={18} spaceAvatar={spaceAvatar} className="-ml-1.5 ring-[1.5px] ring-surface" />
          ))}
          {to.length > MAX_TO ? <span className="ml-0.5 text-act-xxs tabular-nums text-text-faint">+{to.length - MAX_TO}</span> : null}
        </span>
        <span className="shrink-0 text-act-xs text-text-faint">{sentLabel(names)}</span>
        {open ? <span className="flex-1" /> : <span className="min-w-0 flex-1 truncate text-act-sm text-text-muted">{entry.preview}</span>}
        <span className={ROW_TIME_CLASS}>{clockText(entry.at)}</span>
        <RowChevron open={open} />
      </PlainButton>
      {open ? (
        <RowBody>
          <RowText>{previewText(entry.preview)}</RowText>
          {pair ? (
            <RowFoot>
              <ConversationBubble spaceId={spaceId} a={pair[0]} b={pair[1]} open={bubble} onOpenChange={setBubble}>
                <PlainButton className={ROW_LINK_CLASS} onClick={() => setBubble(true)}>看和 {counterpart && "name" in counterpart ? counterpart.name : names[0] ?? "对方"} 的往来</PlainButton>
              </ConversationBubble>
            </RowFoot>
          ) : null}
        </RowBody>
      ) : null}
    </EventShell>
  );
});
