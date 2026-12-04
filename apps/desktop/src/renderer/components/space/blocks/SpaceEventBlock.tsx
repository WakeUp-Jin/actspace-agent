import { memo } from "react";
import type { TabKey, SpaceEvent } from "../model/space-selectors";
import { BoardLine } from "./BoardLine";
import { DispatchCard } from "./DispatchCard";
import { ExternalCard, ReplyEventRow } from "./ExternalCard";
import { JoinCard } from "./JoinCard";
import { KeepCard } from "./KeepCard";
import { MailCard } from "./MailCard";
import { ProposalCard } from "./ProposalCard";
import { RemindCard, ResultCard } from "./ResultCard";

/** 对话里的 Space 块（规范第 7、8 节）：按事件种类分给各张卡。每块最外层带 `data-event-key`，主控靠它滚动定位。 */
export const SpaceEventBlock = memo(function SpaceEventBlock({ event, spaceId, tabKey }: { event: SpaceEvent; spaceId: string; tabKey: TabKey }) {
  switch (event.type) {
    case "mail": return <MailCard entry={event.entry} eventKey={event.key} spaceId={spaceId} tabKey={tabKey} />;
    case "result": return <ResultCard entry={event.entry} eventKey={event.key} spaceId={spaceId} />;
    case "remind": return <RemindCard entry={event.entry} eventKey={event.key} spaceId={spaceId} />;
    case "external": return <ExternalCard entry={event.entry} reply={event.reply} eventKey={event.key} spaceId={spaceId} />;
    case "reply": return <ReplyEventRow entry={event.entry} eventKey={event.key} spaceId={spaceId} />;
    case "dispatch": return <DispatchCard task={event.task} eventKey={event.key} spaceId={spaceId} />;
    case "board": return <BoardLine eventKey={event.key} text={event.text} task={event.task} spaceId={spaceId} />;
    case "join": return <JoinCard member={event.member} eventKey={event.key} spaceId={spaceId} />;
    case "keep": return <KeepCard agentId={event.agentId} state={event.state} eventKey={event.key} spaceId={spaceId} />;
    case "proposal": return <ProposalCard proposal={event.proposal} eventKey={event.key} spaceId={spaceId} />;
  }
});
