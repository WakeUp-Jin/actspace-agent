import { memo } from "react";
import { ArrowRight, ArrowUpRight, Check, Hourglass, LoaderCircle, X } from "lucide-react";
import type { SpaceDetail } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { SpaceTime } from "../SpaceTime";
import { resolveParty, type ResolvedParty, type SpaceEvent } from "../model/space-selectors";
import { useSourceDefinitions } from "../settings/source-meta";
import { AllTile, PartyAvatar } from "./PartyAvatar";
import { feedClick, feedLine, REPLY_STATE_LABEL, partyName, routeText, shortName, type FeedTag, type FeedTone, type ReplyState } from "./feed-model";
import type { ReplyStage } from "../model/space-store";
import { cn } from "../../ui/cn";

const TAG_CLASS: Record<FeedTone, string> = { ok: "text-operational", warn: "text-warning", danger: "text-danger", muted: "text-text-muted" };
const MAX_TO = 3;

function awaitingOf(detail: SpaceDetail, party: ResolvedParty): boolean {
  if (party.kind === "coordinator") return detail.coordinator.status === "awaiting-decision";
  if (party.kind === "agent") return detail.members.find((member) => member.agentId === party.key)?.status === "awaiting-decision";
  return false;
}

function TagLabel({ tag }: { tag: FeedTag }) {
  const Icon = tag.label === "等你决定" ? Hourglass : null;
  return (
    <span className={cn("mr-1.5 inline-flex items-center gap-0.5 align-[1px] text-act-xxs font-medium", TAG_CLASS[tag.tone])}>
      {Icon ? <Icon size={11} aria-hidden="true" /> : null}
      {tag.label}
    </span>
  );
}

function ReplyBadge({ state, error }: { state: ReplyState; error: string | undefined }) {
  const Icon = state === "pending" ? LoaderCircle : state === "sent" ? Check : X;
  const tone = state === "failed" ? "text-danger" : state === "sent" ? "text-operational" : "text-text-muted";
  return (
    <span className={cn("ml-1.5 inline-flex items-center gap-0.5 align-[1px] text-act-xxs", tone)} title={error}>
      <Icon size={11} className={state === "pending" ? "motion-safe:animate-spin" : ""} aria-hidden="true" />
      {REPLY_STATE_LABEL[state]}
    </span>
  );
}

export type FeedRowProps = {
  event: SpaceEvent;
  detail: SpaceDetail;
  stages: ReadonlyMap<string, ReplyStage>;
  /** 本次打开期间实时到的行才播 rise。 */
  fresh: boolean;
  onOpen: (event: SpaceEvent) => void;
};

/** 动态的一行（规范 10.1）。memo：只有这一行的事件、成员头像相关字段变了才重画。 */
export const FeedRow = /* @__PURE__ */ memo(function FeedRow({ event, detail, stages, fresh, onOpen }: FeedRowProps) {
  const definitions = useSourceDefinitions();
  const line = feedLine(event, stages);
  if (!line) return null;
  const sourceLabel = (source: string) => definitions.status === "ready" ? definitions.sources.find((item) => item.kind === source)?.displayName : undefined;
  const from = resolveParty(detail, line.from, sourceLabel);
  const to = line.to.map((party) => resolveParty(detail, party, sourceLabel));
  const shown = to.slice(0, MAX_TO);
  const full = line.toAll ? `${partyName(from)} → 全部` : routeText(from, to);
  // 没有收信人的行（协调 Agent 记了一批任务）：只画发信人，不画箭头。
  const alone = !line.toAll && to.length === 0;
  const goesBoard = feedClick(event, detail).kind === "board";
  const previewMuted = line.solo || (event.type === "external" && (!event.entry.preview.trim() || event.entry.preview === "（早期记录，没有保存内容预览）"));
  return (
    <PlainButton
      className={cn("group relative grid w-full grid-cols-[96px_minmax(0,1fr)_auto] items-start gap-2.5 rounded-act-md px-1.5 py-2 transition-colors duration-(--motion-fast) hover:bg-hover-overlay [cursor:pointer]", fresh && "space-row-fresh")}
      data-feed-row={event.key}
      title={line.solo ? undefined : full}
      onClick={() => onOpen(event)}
    >
      {line.solo ? (
        <span className="flex min-w-0 items-center pt-px">
          <PartyAvatar party={to[0]!} spaceAvatar={detail.space.avatar} size={18} />
        </span>
      ) : (
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="min-w-0 truncate text-act-xxs leading-4 text-text-muted">
            {shortName(from)}
            {alone ? null : <span className="mx-0.5 text-text-faint">→</span>}
            {line.toAll ? "全部" : to.map(shortName).join("、")}
          </span>
          <span className="flex h-[18px] min-w-0 items-center gap-1">
            <PartyAvatar party={from} spaceAvatar={detail.space.avatar} size={18} awaiting={awaitingOf(detail, from)} />
            {alone ? null : <ArrowRight size={12} className="shrink-0 text-text-faint" aria-hidden="true" />}
            {line.toAll ? (
              <AllTile size={18} />
            ) : (
              <span className="inline-flex min-w-0 items-center">
                {shown.map((party, index) => (
                  <PartyAvatar
                    key={index}
                    party={party} spaceAvatar={detail.space.avatar} size={18} awaiting={awaitingOf(detail, party)}
                    className={index > 0 ? "-ml-1.5 ring-[1.5px] ring-surface" : ""}
                  />
                ))}
                {to.length > MAX_TO ? <span className="ml-0.5 text-act-xxs tabular-nums text-text-faint">+{to.length - MAX_TO}</span> : null}
              </span>
            )}
          </span>
        </span>
      )}
      <span className={cn("line-clamp-2 text-act-sm leading-normal [overflow-wrap:anywhere]", previewMuted ? "text-text-faint" : "text-text-main")}>
        {line.tag ? <TagLabel tag={line.tag} /> : null}
        {line.taskId ? (
          <span className="mr-1.5 inline-block rounded-act-sm border border-line bg-surface-subtle px-1 align-[1px] font-mono text-act-xxs leading-4 text-text-muted">{line.taskId}</span>
        ) : null}
        {line.text}
        {line.reply ? <ReplyBadge state={line.reply.state} error={line.reply.error} /> : null}
      </span>
      <span className="pt-px text-act-xxs leading-4 tabular-nums text-text-faint"><SpaceTime at={event.at} /></span>
      <span
        className="pointer-events-none absolute right-1 top-1 inline-flex items-center gap-0.5 rounded-act-pill border border-line bg-surface px-1.5 py-px text-act-xxs text-text-muted opacity-0 transition-opacity duration-(--motion-fast) group-hover:opacity-100 group-focus-visible:opacity-100"
        aria-hidden="true"
      >
        <ArrowUpRight size={11} aria-hidden="true" />
        {goesBoard ? "看板" : "对话"}
      </span>
    </PlainButton>
  );
});
