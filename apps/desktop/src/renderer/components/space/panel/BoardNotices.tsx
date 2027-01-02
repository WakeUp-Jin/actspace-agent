import { memo } from "react";
import { ChevronUp } from "lucide-react";
import type { BoardActor, BoardNotice, SpaceDetail } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { cn } from "../../ui/cn";
import { SpaceTime } from "../SpaceTime";
import { resolveParty } from "../model/space-selectors";
import { BOARD_LIT_CLASS, BoardMoreRows } from "./BoardTaskRows";
import { PartyAvatar } from "./PartyAvatar";
import { partyName } from "./feed-model";

/** 通知在 `limits` 里的键：展开后先挂一页，滚到底再接着挂。 */
export const BOARD_NOTICES = "@notices";

const actorParty = (actor: BoardActor) => (actor.kind === "coordinator" ? ({ kind: "coordinator" } as const) : ({ kind: "agent", agentId: actor.agentId } as const));

const NoticeRow = /* @__PURE__ */ memo(function NoticeRow({ notice, detail, lit }: { notice: BoardNotice; detail: SpaceDetail; lit: boolean }) {
  const author = resolveParty(detail, actorParty(notice.author));
  const withdrawn = notice.withdrawnAt !== undefined;
  return (
    <div
      data-board-id={`notice:${notice.id}`}
      className={cn("grid grid-cols-[22px_minmax(0,1fr)] gap-2.5 rounded-act-sm px-2 py-1.5 transition-colors duration-(--motion-slow)", lit && BOARD_LIT_CLASS)}
    >
      <PartyAvatar party={author} spaceAvatar={detail.space.avatar} size={22} />
      <div>
        <div className={cn("text-act-sm leading-normal [overflow-wrap:anywhere]", withdrawn ? "text-text-faint line-through" : "text-text-main")}>{notice.text}</div>
        <div className="mt-px text-act-xxs text-text-faint">{partyName(author)} · <SpaceTime at={notice.createdAt} />{withdrawn ? " · 已撤回" : ""}</div>
      </div>
    </div>
  );
});

const LABEL_CLASS = "shrink-0 text-act-xs font-semibold text-text-muted";
const COUNT_CLASS = "shrink-0 text-act-xs tabular-nums text-text-faint";

/**
 * 看板底下的通知：平时收成一行，写条数和最新一条；点开是全部通知，最新的在上，自己滚动。
 * `notices` 已经是新的在前；`limit` 是展开后挂到第几条。
 */
export function BoardNotices({ notices, detail, lit, open, limit, onToggle, onMore }: {
  notices: readonly BoardNotice[]; detail: SpaceDetail; lit: string | null; open: boolean; limit: number;
  onToggle: (open: boolean) => void; onMore: (key: string) => void;
}) {
  if (notices.length === 0) {
    return (
      <div data-board-notices="" className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-2">
        <span className={LABEL_CLASS}>通知</span>
        <span className={COUNT_CLASS}>0</span>
      </div>
    );
  }
  const latest = notices.find((notice) => notice.withdrawnAt === undefined);
  return (
    <div data-board-notices="" className="flex min-h-0 shrink-0 flex-col border-t border-line">
      <PlainButton aria-expanded={open} className="flex w-full shrink-0 items-center gap-2 px-4 py-2 hover:bg-hover-overlay [cursor:pointer]" onClick={() => onToggle(!open)}>
        <span className={LABEL_CLASS}>通知</span>
        <span className={COUNT_CLASS}>{notices.length}</span>
        <span className="min-w-0 flex-1 truncate text-act-xs text-text-faint">{open ? "" : latest?.text}</span>
        <ChevronUp size={14} aria-hidden="true" className={cn("shrink-0 text-text-subtle transition-transform duration-(--motion-base)", open && "rotate-180")} />
      </PlainButton>
      {open ? (
        <div className="max-h-64 overflow-y-auto px-2 pb-2">
          {notices.slice(0, limit).map((notice) => <NoticeRow key={notice.id} notice={notice} detail={detail} lit={lit === `notice:${notice.id}`} />)}
          {notices.length > limit ? <BoardMoreRows parent={BOARD_NOTICES} limit={limit} onMore={onMore} /> : null}
        </div>
      ) : null}
    </div>
  );
}
