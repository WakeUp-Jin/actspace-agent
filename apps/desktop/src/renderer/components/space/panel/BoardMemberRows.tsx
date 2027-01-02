import { memo } from "react";
import type { BoardRollup, SpaceDetail } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { resolveParty } from "../model/space-selectors";
import { BoardStatusBar } from "./BoardStatusBar";
import { BoardChevron, BoardProgress } from "./BoardTaskRows";
import { PartyAvatar } from "./PartyAvatar";
import { partyName } from "./feed-model";

/** 「手上没有任务」那一行最多画这么多个头像，再多写「+N」。 */
const IDLE_AVATARS = 8;

const HEAD_CLASS = "flex w-full items-center gap-2 rounded-act-sm px-2 py-1.5 transition-colors duration-(--motion-slow) hover:bg-hover-overlay [cursor:pointer]";

/** 按成员看的一组：一个成员，或者还没派出去的任务（`agentId` 是 null）。点它展开、收起他名下的任务。 */
export const BoardMemberHead = /* @__PURE__ */ memo(function BoardMemberHead({ groupKey, agentId, rollup, count, open, detail, onToggle }: {
  groupKey: string; agentId: string | null; rollup: BoardRollup; count: number; open: boolean; detail: SpaceDetail;
  onToggle: (key: string, open: boolean) => void;
}) {
  const party = agentId === null ? null : resolveParty(detail, { kind: "agent", agentId });
  return (
    <PlainButton aria-expanded={open} data-board-member={agentId ?? ""} className={HEAD_CLASS} onClick={() => onToggle(groupKey, !open)}>
      <BoardChevron open={open} />
      {party ? <PartyAvatar party={party} spaceAvatar={detail.space.avatar} size={18} /> : <span className="size-4.5 shrink-0 rounded-act-sm border border-dashed border-line-strong" aria-hidden="true" />}
      <span className="min-w-0 truncate text-act-sm font-medium leading-5 text-text-main">{party ? partyName(party) : "待派"}</span>
      <span className="min-w-0 flex-1" />
      {party ? (
        <>
          <BoardProgress rollup={rollup} />
          <BoardStatusBar rollup={rollup} size="mini" />
        </>
      ) : <span className="shrink-0 whitespace-nowrap text-act-xs tabular-nums text-text-faint">{count} 件</span>}
    </PlainButton>
  );
});

/** 手上没有没做完的任务的成员：一行头像，不展开。 */
export const BoardIdleRow = /* @__PURE__ */ memo(function BoardIdleRow({ agentIds, detail }: { agentIds: readonly string[]; detail: SpaceDetail }) {
  const shown = agentIds.slice(0, IDLE_AVATARS);
  return (
    <div data-board-idle="" className="flex items-center gap-2 pb-1 pl-7.5 pr-2 pt-2.5 text-act-xs text-text-faint">
      <span className="whitespace-nowrap">手上没有任务 <span className="tabular-nums">{agentIds.length}</span></span>
      <span className="flex items-center">
        {shown.map((agentId) => {
          const party = resolveParty(detail, { kind: "agent", agentId });
          return <span key={agentId} className="-ml-1 flex rounded-act-pill ring-2 ring-surface first:ml-0" title={partyName(party)}><PartyAvatar party={party} spaceAvatar={detail.space.avatar} size={18} /></span>;
        })}
      </span>
      {agentIds.length > shown.length ? <span className="tabular-nums">+{agentIds.length - shown.length}</span> : null}
    </div>
  );
});
