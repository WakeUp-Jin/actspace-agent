import { memo } from "react";
import type { SpaceMemberView } from "@actspace/shared";
import { cn } from "../../ui/cn";
import { PlainButton } from "../../ui/PlainButton";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { viewActions } from "../model/view-store";
import { CARD_CLASS, EventShell } from "./event-shell";
import { useEventHighlight } from "./use-event-highlight";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";

type Joined = { readonly name: string; readonly avatar: number; readonly local: boolean };

/** 加入卡：头像加「{名} 加入了」；局部的有标签「只在这个 Space」，第二行写「新建的」或「从名册拉的」。点头像开它的标签。 */
export const JoinCard = memo(function JoinCard({ member, eventKey, spaceId }: { member: SpaceMemberView; eventKey: string; spaceId: string }) {
  const lit = useEventHighlight(spaceId, eventKey);
  const now = useSpaceSlice<Joined>(spaceId, (model) => {
    const current = model.detail?.members.find((item) => item.agentId === member.agentId) ?? member;
    return { name: current.name, avatar: current.avatar, local: current.local };
  }, jsonEqual);
  return (
    <EventShell eventKey={eventKey} lit={lit} label="加入" className={cn(CARD_CLASS, "flex items-center gap-2.5 px-3 py-2")}>
      <PlainButton className="shrink-0 rounded-act-pill" aria-label={`打开 ${now.name} 的标签`} onClick={() => viewActions.openTab(spaceId, member.agentId)}>
        <AgentAvatar id={member.agentId} avatar={now.avatar} size={22} local={now.local} />
      </PlainButton>
      <div className="flex min-w-0 flex-col">
        <span className="flex items-center gap-1.5 text-act-sm text-text-main">
          <b className="truncate font-semibold">{now.name}</b> 加入了
          {now.local ? <span className="shrink-0 rounded-act-pill bg-surface-subtle px-1.5 text-act-xxs text-text-muted">只在这个 Space</span> : null}
        </span>
        <span className="text-act-xxs text-text-faint">{now.local ? "新建的" : "从名册拉的"}</span>
      </div>
    </EventShell>
  );
});
