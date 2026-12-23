import { memo } from "react";
import type { SpaceMessageIndexEntry } from "@actspace/shared";
import { CARD_CLASS, EventShell } from "./event-shell";
import { ReplyRow } from "./ReplyRow";
import { useExternalView } from "./use-external-view";
import { useEventHighlight } from "./use-event-highlight";
import { cn } from "../../ui/cn";

/** 独立的对外回复事件（对应的外部消息不在窗口里）：只有回复行。 */
export const ReplyEventRow = memo(function ReplyEventRow({ entry, eventKey, spaceId, onRetry }: {
  entry: SpaceMessageIndexEntry;
  eventKey: string;
  spaceId: string;
  onRetry?: (eventId: string) => void;
}) {
  const lit = useEventHighlight(spaceId, eventKey);
  const source = entry.to[0]?.kind === "external" ? entry.to[0].source : "";
  const view = useExternalView(spaceId, source, entry.eventId, entry.subscriptionId);
  const retry = onRetry && entry.eventId ? () => onRetry(entry.eventId as string) : undefined;
  return (
    <EventShell eventKey={eventKey} lit={lit} label="对外回复" className={cn(CARD_CLASS, "overflow-hidden [&>div]:border-t-0")}>
      <ReplyRow text={entry.preview} status={view.status} error={view.error} onRetry={retry} />
    </EventShell>
  );
});
