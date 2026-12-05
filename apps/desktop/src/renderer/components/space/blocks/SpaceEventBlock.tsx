import { memo, useCallback, useRef } from "react";
import { retrySubscriptionReply } from "../../../api/subscriptions";
import { describeFailure } from "../../../hooks/use-async-load";
import { notifySpace } from "../toast/space-toast";
import { COORD_TAB, partyKey, type TabKey, type SpaceEvent } from "../model/space-selectors";
import { BoardLine } from "./BoardLine";
import { DispatchRow } from "./DispatchRow";
import { ExternalInputRow, MailInputRow, ResultInputRow } from "./InputRow";
import { JoinCard } from "./JoinCard";
import { KeepCard } from "./KeepCard";
import { ProposalCard } from "./ProposalCard";
import { ReplyEventRow } from "./ReplyEventRow";
import { SentMailRow } from "./SentMailRow";
import { TaskCard } from "./TaskCard";

/** 「重试」：重发失败的对外回复。进行中的不重复发；被拒绝（已发出等）时把原因用 toast 告诉用户，状态由订阅推送更新。 */
function useRetryReply(spaceId: string): (eventId: string) => void {
  const inFlight = useRef(new Set<string>());
  return useCallback((eventId: string) => {
    if (inFlight.current.has(eventId)) return;
    inFlight.current.add(eventId);
    retrySubscriptionReply(spaceId, eventId)
      .catch((failure: unknown) => notifySpace(describeFailure(failure, "没能重发，请稍后再试。")))
      .finally(() => { inFlight.current.delete(eventId); });
  }, [spaceId]);
}

/**
 * 对话里的 Space 块（设计规范第 3、4、5 节）：按事件种类和当前标签分给各个行。每块最外层带 `data-event-key`，主控靠它滚动定位。
 * `fullText` 是这封信在当前会话里被读到时的原文（输入行展开用）；`mailKey` 是合进这条派活里的那封自动信的事件 key。
 */
export const SpaceEventBlock = memo(function SpaceEventBlock({ event, spaceId, tabKey, fullText, mailKey }: {
  event: SpaceEvent;
  spaceId: string;
  tabKey: TabKey;
  fullText?: string | undefined;
  mailKey?: string | undefined;
}) {
  const retryReply = useRetryReply(spaceId);
  switch (event.type) {
    case "mail":
      return partyKey(event.entry.from) === tabKey
        ? <SentMailRow entry={event.entry} eventKey={event.key} spaceId={spaceId} tabKey={tabKey} />
        : <MailInputRow entry={event.entry} eventKey={event.key} spaceId={spaceId} tabKey={tabKey} fullText={fullText} />;
    case "result": return <ResultInputRow entry={event.entry} eventKey={event.key} spaceId={spaceId} />;
    case "remind": return null;
    case "external": return <ExternalInputRow entry={event.entry} reply={event.reply} eventKey={event.key} spaceId={spaceId} onRetry={retryReply} />;
    case "reply": return <ReplyEventRow entry={event.entry} eventKey={event.key} spaceId={spaceId} onRetry={retryReply} />;
    case "dispatch":
      return tabKey === COORD_TAB
        ? <DispatchRow task={event.task} eventKey={event.key} mailKey={mailKey} spaceId={spaceId} />
        : <TaskCard task={event.task} eventKey={event.key} mailKey={mailKey} spaceId={spaceId} />;
    case "board": return <BoardLine eventKey={event.key} text={event.text} task={event.task} spaceId={spaceId} />;
    case "join": return <JoinCard member={event.member} eventKey={event.key} spaceId={spaceId} />;
    case "keep": return <KeepCard agentId={event.agentId} eventKey={event.key} spaceId={spaceId} />;
    case "proposal": return <ProposalCard proposal={event.proposal} eventKey={event.key} spaceId={spaceId} />;
  }
});
