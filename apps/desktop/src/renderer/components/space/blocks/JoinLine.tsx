import { memo, useMemo } from "react";
import { PlainButton } from "../../ui/PlainButton";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { viewActions } from "../model/view-store";
import type { JoinItem } from "../session/space-timeline";
import { EventShell } from "./event-shell";
import { useEventHighlight } from "./use-event-highlight";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";

type Joined = { readonly id: string; readonly name: string; readonly avatar: number; readonly local: boolean };

/** 成员加入一行：头像、名字、「加入了」；连续加入的合成一行，头像叠在一起。点名字开它的标签。 */
export const JoinLine = memo(function JoinLine({ lineKey, items, spaceId }: { lineKey: string; items: readonly JoinItem[]; spaceId: string }) {
  const keys = useMemo(() => [lineKey, ...items.map((item) => item.key)], [lineKey, items]);
  const lit = useEventHighlight(spaceId, keys);
  const members = useSpaceSlice<Joined[]>(spaceId, (model) => items.map(({ event: { member } }) => {
    const now = model.detail?.members.find((entry) => entry.agentId === member.agentId) ?? member;
    return { id: now.agentId, name: now.name, avatar: now.avatar, local: now.local };
  }), jsonEqual);
  return (
    <EventShell eventKey={lineKey} lit={lit} label="加入">
      <div className="flex min-w-0 items-center gap-2 px-[var(--conversation-text-inset)] text-act-sm leading-5 text-text-muted">
        <span className="flex shrink-0 -space-x-1">
          {members.map((member) => <AgentAvatar key={member.id} id={member.id} avatar={member.avatar} size={18} local={member.local} />)}
        </span>
        <span className="min-w-0 truncate">
          {members.map((member, index) => (
            <span key={member.id}>
              {index > 0 ? "、" : null}
              <PlainButton className="rounded-act-xs font-semibold text-text-main hover:underline" onClick={() => viewActions.openTab(spaceId, member.id)}>{member.name}</PlainButton>
            </span>
          ))}
          {" 加入了"}
        </span>
      </div>
    </EventShell>
  );
});
