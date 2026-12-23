import { memo, useCallback, useMemo, useRef } from "react";
import type { SpaceDetail } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { Button } from "../../ui/Button";
import { PartyAvatar } from "./PartyAvatar";
import { FeedRow } from "./FeedRow";
import { PanelEmptyText, gatePanel } from "./panel-gate";
import { feedClick, filterNames, stabilizeEvents, toggleFilterKey } from "./feed-model";
import { useFeedScroll, useReachTop } from "./use-feed-scroll";
import { useStableDetail } from "./use-stable-detail";
import { COORD_TAB, buildEvents, feedEvents, resolveParty, type SpaceEvent, type TabKey } from "../model/space-selectors";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import { panelOf, selectSpaceUi, useSpaceView, viewActions } from "../model/view-store";
import { cn } from "../../ui/cn";

const NO_KEYS: ReadonlySet<TabKey> = new Set();
const NARROW_PANEL_MAX_WIDTH = 900;

/** 筛选行：「只看」加一排头像（协调 Agent 和全部成员），可多选切换；等你决定的头像带黄点。 */
const FilterChips = memo(function FilterChips({ detail, filter, onToggle }: { detail: SpaceDetail; filter: readonly TabKey[]; onToggle: (key: TabKey) => void }) {
  const chips = [
    { key: COORD_TAB, party: resolveParty(detail, { kind: "coordinator" }), awaiting: detail.coordinator.status === "awaiting-decision" },
    ...detail.members.map((member) => ({
      key: member.agentId,
      party: resolveParty(detail, { kind: "agent", agentId: member.agentId }),
      awaiting: member.status === "awaiting-decision",
    })),
  ];
  const active = filter.length > 0;
  return (
    <div className="flex flex-wrap items-center gap-1 px-0.5 pb-2">
      <span className="mr-1 text-act-xxs text-text-faint">只看</span>
      {chips.map(({ key, party, awaiting }) => {
        const pressed = filter.includes(key);
        const name = party.kind === "agent" || party.kind === "coordinator" ? party.name : "";
        return (
          <PlainButton
            key={key}
            aria-pressed={pressed}
            title={awaiting ? `${name} · 等你决定` : name}
            aria-label={name}
            data-filter-chip={key}
            className={cn(
              "inline-flex rounded-act-md p-0.5 transition-[background-color,opacity] duration-(--motion-fast) [cursor:pointer]",
              pressed ? "bg-selected ring-1 ring-line-strong" : "hover:bg-hover-overlay",
              active && !pressed && "opacity-45 hover:opacity-100",
            )}
            onClick={() => onToggle(key)}
          >
            <PartyAvatar party={party} spaceAvatar={detail.space.avatar} size={22} awaiting={awaiting} />
          </PlainButton>
        );
      })}
    </div>
  );
});

export type ActivityPanelProps = { spaceId: string; tabKey: TabKey };

/** 右栏「动态」（规范 10.1）：消息、结果、看板、外面来的话、新成员，按时间排；点一行跳到对应位置。 */
export function ActivityPanel({ spaceId, tabKey }: ActivityPanelProps) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);
  const ui = useSpaceView((state) => selectSpaceUi(state, spaceId));
  const panel = panelOf(ui, tabKey);
  const filterKey = panel.feedFilter.join("\n");
  const filter = useMemo<readonly TabKey[]>(() => (filterKey ? filterKey.split("\n") : []), [filterKey]);
  const detail = useStableDetail(model.detail);

  const eventCache = useRef<ReadonlyMap<string, SpaceEvent>>(new Map());
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只认这几块数据，换了别的字段（翻页中、库）不必重算
  const events = useMemo(
    () => {
      const { list, map } = stabilizeEvents(eventCache.current, buildEvents(model));
      eventCache.current = map;
      return list;
    },
    [model.detail, model.messages, model.board, model.proposals, model.everSuggestedKeep],
  );
  const allRows = useMemo(() => feedEvents(events, NO_KEYS), [events]);
  const rows = useMemo(() => (filter.length === 0 ? allRows : feedEvents(events, new Set(filter))), [events, allRows, filter]);

  const rootRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  useFeedScroll(rootRef, rows[0]?.key, rows[rows.length - 1]?.key);
  const hasEarlier = model.nextBefore !== undefined && model.messages.status === "ready";
  useReachTop(sentinelRef, hasEarlier, () => { void actions?.loadEarlier(); }, `${model.nextBefore}:${model.earlierLoading}:${rows.length}`);

  const toggle = useCallback((key: TabKey) => viewActions.setFeedFilter(spaceId, tabKey, toggleFilterKey(filter, key)), [spaceId, tabKey, filter]);
  const clearFilter = useCallback(() => viewActions.setFeedFilter(spaceId, tabKey, []), [spaceId, tabKey]);

  const latestDetail = useRef(detail);
  latestDetail.current = detail;
  const open = useCallback((event: SpaceEvent) => {
    const current = latestDetail.current;
    if (!current) return;
    if (typeof window !== "undefined" && window.innerWidth <= NARROW_PANEL_MAX_WIDTH) viewActions.setPanelOpen(false);
    const click = feedClick(event, current);
    if (click.kind === "board") {
      viewActions.showOnBoard(spaceId, click.target);
    } else {
      viewActions.openTab(spaceId, click.tab);
      viewActions.highlightMessage(spaceId, click.messageKey);
    }
  }, [spaceId]);

  const retry = useCallback(() => actions?.retry(), [actions]);
  const gate = gatePanel(model, [model.messages, model.board], retry);
  if (gate) return <div>{gate}</div>;
  if (!detail) return null;

  const liveIds = model.liveIds;
  return (
    <div ref={rootRef} data-panel="activity">
      <div ref={sentinelRef} aria-hidden="true" className="h-px" />
      {hasEarlier && model.earlierLoading ? <p role="status" className="pb-2 text-center text-act-xxs text-text-faint">加载更早的…</p> : null}
      <FilterChips detail={detail} filter={filter} onToggle={toggle} />
      {filter.length > 0 ? (
        <div className="mx-0.5 mb-2 flex items-center gap-2 rounded-act-md border border-line bg-surface-subtle py-1 pl-2.5 pr-1 text-act-xs text-text-muted">
          <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">只看和 {filterNames(filter, detail)} 有关的 · {rows.length} 条</span>
          <Button variant="secondary" size="xs" onClick={clearFilter}>看全部</Button>
        </div>
      ) : null}
      <div className="flex flex-col">
        {rows.length === 0 ? (
          <PanelEmptyText>
            {allRows.length === 0 ? "这里会按时间排下 Space 里发生的事：消息、结果、看板、外面来的话、新成员。" : "没有和它有关的。"}
          </PanelEmptyText>
        ) : rows.map((event) => (
          <FeedRow
            key={event.key} event={event} detail={detail} stages={model.replyStages}
            fresh={event.key.startsWith("msg:") && liveIds.has(event.key.slice(4))} onOpen={open}
          />
        ))}
      </div>
    </div>
  );
}
