import { ArrowUp, Search, X } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { Button } from "../../ui/Button";
import { IconButton } from "../../ui/IconButton";
import { FeedMemberFilter } from "./FeedMemberFilter";
import { FeedRow } from "./FeedRow";
import { PanelEmptyText, gatePanel } from "./panel-gate";
import { feedClick, filterNames, matchesFeedQuery, stabilizeEvents, toggleFilterKey } from "./feed-model";
import { useEarlierFeed, useFeedScroll } from "./use-feed-scroll";
import { useStableDetail } from "./use-stable-detail";
import { buildEvents, feedEvents, type SpaceEvent, type TabKey } from "../model/space-selectors";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import { panelOf, selectSpaceUi, useSpaceView, viewActions } from "../model/view-store";

const NO_KEYS: ReadonlySet<TabKey> = new Set();

export type ActivityPanelProps = { spaceId: string; tabKey: TabKey; compact?: boolean };

/** 右栏「动态」（规范 10.1）：消息、结果、看板、外面来的话、新成员，按时间排；点一行跳到对应位置。 */
export function ActivityPanel({ spaceId, tabKey, compact = false }: ActivityPanelProps) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);
  const ui = useSpaceView((state) => selectSpaceUi(state, spaceId));
  const filter = panelOf(ui, tabKey).feedFilter;
  const [query, setQuery] = useState<string | null>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const search = query?.trim().toLowerCase() ?? "";
  const filterKey = JSON.stringify([tabKey, filter, search]);
  const closeSearch = () => {
    setQuery(null);
    requestAnimationFrame(() => searchButton.current?.focus());
  };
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
  const before = detail && model.phase === "ready" && model.messages.status === "ready" && model.board.status === "ready"
    ? model.nextBefore : undefined;
  // 看板和加入记录不分页。只展示已读到的时间段，避免翻页时把更早的信插进已经浏览过的列表。
  const oldest = before !== undefined && model.messages.status === "ready" ? model.messages.value[0]?.at : undefined;
  const allRows = useMemo(() => feedEvents(events, NO_KEYS, oldest), [events, oldest]);
  const rows = useMemo(() => {
    const related = filter.length ? feedEvents(events, new Set(filter), oldest) : allRows;
    return search && detail ? related.filter((event) => matchesFeedQuery(event, detail, search)) : related;
  }, [events, allRows, filter, oldest, search, detail]);
  const { scroller, pending, latest, onScroll } = useFeedScroll(rows, filterKey);
  const { sentinel, failed, paused, retry: retryEarlier } = useEarlierFeed(actions, before, model.earlierLoading, filterKey);

  const toggle = useCallback((key: TabKey) => viewActions.setFeedFilter(spaceId, tabKey, toggleFilterKey(filter, key)), [spaceId, tabKey, filter]);
  const clearFilter = useCallback(() => viewActions.setFeedFilter(spaceId, tabKey, []), [spaceId, tabKey]);

  const latestDetail = useRef(detail);
  latestDetail.current = detail;
  const open = useCallback((event: SpaceEvent) => {
    const current = latestDetail.current;
    if (!current) return;
    const click = feedClick(event, current);
    if (click.kind === "board") {
      viewActions.showOnBoard(spaceId, click.target);
    } else {
      viewActions.openTab(spaceId, click.tab, { closePanel: compact });
      viewActions.highlightMessage(spaceId, click.messageKey);
    }
  }, [spaceId, compact]);

  const retry = useCallback(() => actions?.retry(), [actions]);
  const gate = gatePanel(model, [model.messages, model.board], retry);
  if (gate) return <div className="p-2.5">{gate}</div>;
  if (!detail) return null;

  const partial = before !== undefined;
  const names = filterNames(filter, detail);
  const scope = filter.length === 2 ? `${names} 的直接往来` : filter.length ? `与 ${names} 有关` : "全部动态";
  const count = `${rows.length}${partial ? "+" : ""} 条`;
  const total = <span className="min-w-9 shrink-0 whitespace-nowrap text-right text-act-xs tabular-nums text-text-faint"
    title={`${scope}，${partial ? "已加载 " : "共 "}${rows.length} 条`}>{count}</span>;
  const empty = search ? "没有匹配的动态。" : filter.length === 2 ? "这两位成员之间还没有直接往来。"
    : filter.length ? "没有和它有关的。" : "这里会按时间排下 Space 里发生的事：消息、结果、看板、外面来的话、新成员。";
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-panel="activity">
      <div role="group" aria-label={scope} className="flex h-11 shrink-0 items-center gap-0.5 border-b border-line px-2">
        {query === null ? (
          <>
            <FeedMemberFilter detail={detail} filter={filter} events={allRows} partial={partial} onToggle={toggle} onClear={clearFilter} />
            {total}
            <IconButton ref={searchButton} label="搜索动态" onClick={() => setQuery("")}><Search size={16} /></IconButton>
          </>
        ) : (
          <>
            <Search size={16} className="shrink-0 text-text-faint" aria-hidden />
            <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} aria-label="搜索当前动态" placeholder="搜索当前动态"
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.stopPropagation(); closeSearch(); }
              }}
              className="h-8 min-w-0 flex-1 rounded-act-sm px-1 text-act-sm outline-none placeholder:text-text-faint focus-visible:ring-1 focus-visible:ring-focus-ring" />
            {total}
            <IconButton label="关闭搜索" onClick={closeSearch}><X size={16} /></IconButton>
          </>
        )}
      </div>
      {pending > 0 && (
        <div className="relative flex justify-center">
          <Button variant="primary" shape="pill" size="xs" className="absolute top-2 z-10" onClick={latest}>
            <ArrowUp size={14} aria-hidden />{pending} 条新动态
          </Button>
        </div>
      )}
      <div ref={scroller} onScroll={onScroll} data-feed-scroll className="relative min-h-0 flex-1 overflow-y-auto px-2.5 pt-1 pb-4 [overflow-anchor:none]">
        {!rows.length && !partial && <PanelEmptyText>{empty}</PanelEmptyText>}
        {rows.map((event) => (
          <FeedRow key={event.key} event={event} detail={detail} stages={model.replyStages}
            fresh={event.key.startsWith("msg:") && model.liveIds.has(event.key.slice(4))} onOpen={open} />
        ))}
        {partial && (
          <div ref={sentinel} className="flex min-h-1 items-center justify-center gap-2 text-act-xs text-text-faint">
            {model.earlierLoading ? <p role="status" className="py-2">加载更早的动态…</p> : failed ? (
              <><span role="alert">更早的动态读取失败</span><Button variant="secondary" size="xs" onClick={retryEarlier}>重试</Button></>
            ) : paused || typeof IntersectionObserver === "undefined" ? (
              <Button variant="ghost" size="xs" onClick={retryEarlier}>加载更早的动态</Button>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
