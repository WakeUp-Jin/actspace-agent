import { memo, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "../../ui/cn";
import { PlainButton } from "../../ui/PlainButton";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { useOpen } from "../session/open-state";
import { ActivitySummary } from "../session/RunningTail";
import type { FlatItem, FoldSummary } from "../session/space-timeline";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";

type Face = { readonly id: string; readonly avatar: number | null; readonly local: boolean };

/** 头像最多叠几个：群发的信会把全体成员都算进来。 */
const FACES_SHOWN = 4;

/** 来往多了收成的一行（front-space-消息流收敛.md 第 5 节）：头像叠加「6 条消息，运行 3 条命令…」。 */
export const FoldLine = memo(function FoldLine({ foldKey, items, summary, spaceId, unsent, children }: {
  foldKey: string;
  items: readonly FlatItem[];
  summary: FoldSummary;
  spaceId: string;
  /** 收着时仍露在外面的、没发出去的消息。 */
  unsent: ReactNode;
  children: () => ReactNode;
}) {
  const text = [`${summary.messages} 条消息`, summary.process].filter(Boolean).join("，");
  const [open, toggle] = useOpen(foldKey);
  const active = !open && items.some((item) => item.kind === "process" && item.active);
  const faces = useSpaceSlice<Face[]>(spaceId, (model) => summary.members.map((id) => {
    const member = model.detail?.members.find((entry) => entry.agentId === id);
    return { id, avatar: member?.avatar ?? null, local: member?.local ?? false };
  }), jsonEqual);
  return (
    <div className="flex flex-col gap-2" data-fold>
      <PlainButton className="group/fold flex w-full min-w-0 items-center gap-2 rounded-act-sm px-[var(--conversation-text-inset)] text-left text-act-sm leading-5 text-text-muted hover:text-text-main" aria-expanded={open} onClick={toggle}>
        {faces.length > 0 ? (
          <span className="flex shrink-0 -space-x-1" data-fold-avatars>
            {faces.slice(0, FACES_SHOWN).map((face) => <AgentAvatar key={face.id} id={face.id} avatar={face.avatar} size={18} local={face.local} />)}
          </span>
        ) : null}
        <span className="min-w-0 truncate">{active ? <ActivitySummary items={items} text={text} /> : text}</span>
        <ChevronRight size={13} className={cn("shrink-0 text-text-faint opacity-0 transition-transform group-hover/fold:opacity-100 group-focus-visible/fold:opacity-100 motion-reduce:transition-none", open && "rotate-90 opacity-100")} aria-hidden="true" data-quiet-chevron />
      </PlainButton>
      {open ? children() : unsent}
    </div>
  );
});
