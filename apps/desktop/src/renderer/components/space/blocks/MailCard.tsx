import { memo, useCallback, useState } from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import type { SpaceMessageIndexEntry } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { PlainButton } from "../../ui/PlainButton";
import { partyKey, type ResolvedParty, type TabKey } from "../model/space-selectors";
import { ConversationBubble, keyParty } from "./ConversationBubble";
import { clockText } from "./clock-text";
import { CARD_CLASS, EventShell } from "./event-shell";
import { PartyAvatar } from "./party";
import { useEventHighlight } from "./use-event-highlight";
import { useParties } from "./use-parties";

const MAX_TO = 3;
const nameOf = (party: ResolvedParty | undefined): string => (party && "name" in party ? party.name : "你");

/** 这封信放在哪个标签里看：我发的写「发给 X」，别人发的写「来自 X」。 */
export function mailLabel(from: ResolvedParty, to: readonly ResolvedParty[], tabKey: TabKey): string {
  const mine = "key" in from && from.key === tabKey;
  if (!mine) return `来自 ${nameOf(from)}`;
  return to.length > 1 ? `发给 ${to.length} 人` : `发给 ${nameOf(to[0])}`;
}

/** 往来气泡里的两个人：当前标签在收信人里就是（发信人，标签），否则（发信人，第一个收信人）。 */
export function bubblePair(entry: SpaceMessageIndexEntry, tabKey: TabKey): readonly [TabKey, TabKey] | null {
  const from = partyKey(entry.from);
  if (!from) return null;
  const to = entry.to.map(partyKey).filter((key): key is TabKey => key !== null && key !== from);
  const other = to.includes(tabKey) ? tabKey : to[0];
  return other ? [from, other] : null;
}

/** 信：Agent 之间的消息。一行；点开看正文预览和「看和 X 的往来」。 */
export const MailCard = memo(function MailCard({ entry, eventKey, spaceId, tabKey }: { entry: SpaceMessageIndexEntry; eventKey: string; spaceId: string; tabKey: TabKey }) {
  const [open, setOpen] = useState(false);
  const [bubble, setBubble] = useState(false);
  const expand = useCallback(() => setOpen(true), []);
  const lit = useEventHighlight(spaceId, eventKey, expand);
  const { parties, spaceAvatar } = useParties(spaceId, [entry.from, ...entry.to]);
  const pair = bubblePair(entry, tabKey);
  const pairParties = useParties(spaceId, pair ? [keyParty(pair[0]), keyParty(pair[1])] : []).parties;
  const [from, ...to] = parties;
  if (!from) return null;
  const shown = to.slice(0, MAX_TO);
  const counterpart = pair ? pairParties[pair[1] === tabKey ? 0 : 1] : undefined;
  return (
    <EventShell eventKey={eventKey} lit={lit} label="信" className={CARD_CLASS}>
      <ConversationBubble spaceId={spaceId} a={pair?.[0] ?? ""} b={pair?.[1] ?? ""} open={bubble && pair !== null} onOpenChange={setBubble}>
        <div className="flex items-center gap-2 px-3 py-2">
          <PlainButton
            className="inline-flex shrink-0 items-center gap-1 rounded-act-pill"
            aria-label="看往来"
            disabled={pair === null}
            onClick={() => setBubble(true)}
          >
            <PartyAvatar party={from} size={18} spaceAvatar={spaceAvatar} />
            <ArrowRight size={12} className="shrink-0 text-text-faint" aria-hidden="true" />
            <span className="inline-flex items-center">
              {shown.map((party, index) => (
                <PartyAvatar key={index} party={party} size={18} spaceAvatar={spaceAvatar} className={index > 0 ? "-ml-1.5 ring-[1.5px] ring-surface" : ""} />
              ))}
              {to.length > MAX_TO ? <span className="ml-0.5 text-act-xxs tabular-nums text-text-faint">+{to.length - MAX_TO}</span> : null}
            </span>
          </PlainButton>
          <PlainButton
            className="flex min-w-0 flex-1 items-center gap-2 rounded-act-sm"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            <span className="shrink-0 text-act-xxs font-medium text-text-muted">{mailLabel(from, to, tabKey)}</span>
            <span className="min-w-0 flex-1 truncate text-act-sm text-text-main">{entry.preview}</span>
            <span className="shrink-0 text-act-xxs tabular-nums text-text-faint">{clockText(entry.at)}</span>
            <ChevronDown size={13} className={`shrink-0 text-text-faint transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} aria-hidden="true" />
          </PlainButton>
        </div>
      </ConversationBubble>
      {open ? (
        <div className="flex flex-col gap-2 border-t border-line px-3 py-2.5">
          <p className="text-act-sm leading-relaxed text-text-main [overflow-wrap:anywhere]" data-mail-body>{entry.preview}</p>
          {pair ? (
            <div>
              <Button variant="secondary" size="xs" onClick={() => setBubble(true)}>看和{nameOf(counterpart)}的往来</Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </EventShell>
  );
});
