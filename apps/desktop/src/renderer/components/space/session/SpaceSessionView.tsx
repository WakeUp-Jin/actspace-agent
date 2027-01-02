import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import type { ComposerAttachment } from "@actspace/shared";
import { SessionProjectionScope, useOptionalSessionProjection } from "../../../session";
import { useSessionTranscript } from "../../../session/use-session-transcript";
import { useSessionLocalState } from "../../../session/session-local-store";
import { isLocalSession } from "../../../target/locate-session";
import { loadEarlier } from "../../../session/session-pages";
import { sameStringList } from "../../../session/transcript-context";
import { useSideChatRuntime, type SideChatRuntimeValue } from "../../right-panel/side-chat/side-chat-runtime";
import { groupMessagesIntoTurns, userInputHistory } from "../../conversation/turns";
import { useStickToBottom } from "../../conversation/use-stick-to-bottom";
import { CoordinatorSteers } from "../../conversation/InlineSteers";
import { useTurnEndAnnouncement } from "../../conversation/use-turn-announcement";
import { ScrollToBottomButton } from "../../ScrollToBottomButton";
import { Button } from "../../ui/Button";
import { useSpaceMessageFlow } from "../../conversation/display-settings";
import { useRetryReply } from "../blocks/use-retry-reply";
import { COORD_TAB, buildEvents, conversationEvents, dispatchMailLinks, tabInfo, type TabKey } from "../model/space-selectors";
import { EMPTY_NOTICE_INDEX, indexSpaceNotices } from "../model/space-notices";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import { selectSpaceUi, useSpaceView, viewActions } from "../model/view-store";
import { isRemoteMember } from "../model/remote-member";
import { hasNarrowInput } from "../roster/engine-agent";
import { SpaceReplyAnnotations } from "./SpaceReplyAnnotations";
import { SpaceDock, type SpaceDockTranscript } from "./SpaceDock";
import { MemberHeader, WorktreeLine } from "./MemberHeader";
import { SpaceBlank } from "./SpaceBlank";
import { SpaceEmptyMember } from "./SpaceEmptyMember";
import { SpaceFileScope } from "./SpaceFileScope";
import { openAttachmentPreview } from "../../conversation/open-attachment-preview";
import { spaceRightPanel } from "../model/space-right-panel";
import { BREAKOUT_CLASS, NOTE_CLASS, SCROLL_CLASS, STACK_CLASS } from "./session-styles";
import { createOpenStore, OpenStoreContext } from "./open-state";
import { CurrentActivity, RunningTail } from "./RunningTail";
import { StreamItems, type StreamContext } from "./SpaceStream";
import { buildStream, buildTurnEntries, EMPTY_STABLE, eventItems, locateEvent, matchSpaceTools, stableMessages, topLevelKey, type TrafficItem, type TurnCache, type ViewItem } from "./space-timeline";
import { sameList, sameMap, useSameValue } from "./use-same-value";
import { useBlockTimes } from "./use-block-times";
import { useEarlierOnScroll } from "./use-earlier-on-scroll";
import { useSpaceOpeners } from "./use-space-openers";
import { useTrimAtBottom } from "./use-trim-at-bottom";
import { useTimelineTail } from "./use-timeline-tail";

/**
 * 一个标签的完整对话视图（规范第 6、7、8 节）：同一个 Space 里只给当前标签挂这个组件，
 * 其他标签只读后端推的状态，不各自拉消息。按 tabKey 换 key，切标签时整条重建。
 */
export const SpaceSessionView = memo(function SpaceSessionView({ spaceId, tabKey }: { spaceId: string; tabKey: TabKey }) {
  const runtime = useSideChatRuntime();
  const model = useSpaceModel(spaceId);
  const info = model.detail ? tabInfo(model.detail, tabKey) : null;
  if (!runtime || !info) return null;
  // 远程成员第一次调用之前没有会话：不开投影、不读消息，只画成员资料。
  if (info.sessionId === null) return <SpaceEmptyMember key={`${spaceId}:${tabKey}`} spaceId={spaceId} tabKey={tabKey} />;
  return (
    <SessionProjectionScope sessionId={info.sessionId}>
      <SpaceSessionBody key={`${spaceId}:${tabKey}`} spaceId={spaceId} tabKey={tabKey} sessionId={info.sessionId} runtime={runtime} />
    </SessionProjectionScope>
  );
});

/**
 * 消息流本体。单独成组件，放在 `SpaceFileScope` 里面：打开文件要用那里换上的运行目标。
 */
function SessionStream({ context, items, trimKey }: { context: Omit<StreamContext, "openers">; items: readonly ViewItem[]; trimKey?: string }) {
  const openers = useSpaceOpeners(context.sessionId);
  const streamContext = useMemo(() => ({ ...context, openers }), [context, openers]);
  return <StreamItems items={items} context={streamContext} trimKey={trimKey} />;
}

function SpaceSessionBody({ spaceId, tabKey, sessionId, runtime }: { spaceId: string; tabKey: TabKey; sessionId: string; runtime: SideChatRuntimeValue }) {
  const { localStore, sessionStore, retain, markRead } = runtime;
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);
  const detail = model.detail;
  const info = detail ? tabInfo(detail, tabKey) : null;
  const projection = useOptionalSessionProjection();
  const cell = projection?.sessionId === sessionId ? projection.cell : null;
  const transcript = useSessionTranscript(runtime, sessionId, undefined, "separate-tail");
  const { sessionRecord, live } = transcript;
  // 只有消息结构或可见性改变时重新分轮。同一段内的文字追加由末行订阅。
  const stableRef = useRef(EMPTY_STABLE);
  const messages = useMemo(() => {
    stableRef.current = stableMessages(stableRef.current, transcript.messages);
    return stableRef.current.list;
  }, [transcript.messages]);
  // Space 里读到的信、结果通知、外部消息（`taskKind: "space"` 通知）由输入行和「任务」卡代替，不在这里再画一遍。
  const turns = useMemo(() => groupMessagesIntoTurns(messages, { hideSpaceNotices: true }), [messages]);
  useTurnEndAnnouncement(sessionId, live.isStreaming, turns);
  // 「信的原文」索引只扫新增的消息。
  const noticeIndexRef = useRef(EMPTY_NOTICE_INDEX);
  const noticeIndex = useMemo(() => {
    noticeIndexRef.current = indexSpaceNotices(noticeIndexRef.current, messages);
    return noticeIndexRef.current;
  }, [messages]);
  // buildEvents 只读这几块；detail 里的状态变化不影响事件（成员加入除外，它在 members 里）。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只依赖 buildEvents 真正读的那几块，model 整个对象每次推送都换
  const spaceEvents = useMemo(
    () => buildEvents(model),
    [model.detail?.members, model.detail?.space.keepSuggested, model.detail?.space.keepDismissed, model.messages, model.board, model.proposals, model.everSuggestedKeep],
  );
  // 派活时自动发的信：不单独画，合进派活行 / 「任务」卡；点那封信（动态面板）落到派活那一行。
  const mailLinks = useMemo(() => dispatchMailLinks(spaceEvents), [spaceEvents]);
  const mailOfTask = useMemo(() => new Map([...mailLinks].map(([mailKey, taskId]) => [taskId, mailKey])), [mailLinks]);
  const events = useMemo(() => conversationEvents(spaceEvents, tabKey, mailLinks), [spaceEvents, tabKey, mailLinks]);
  const isCoordinator = tabKey === COORD_TAB;
  const mode = useSpaceMessageFlow();
  const timeOf = useBlockTimes(sessionRecord, live);
  const lastTurnId = turns.at(-1)?.id ?? null;
  const turnCache = useRef<TurnCache>(new Map());
  const entries = useMemo(() => {
    turnCache.current = buildTurnEntries(turnCache.current, turns, { activeId: live.isStreaming ? lastTurnId : null, coordinator: isCoordinator, timeOf });
    return turnCache.current;
  }, [turns, live.isStreaming, lastTurnId, isCoordinator, timeOf]);
  const tools = useSameValue(useMemo(() => [...entries.values()].flatMap((turn) => turn.tools), [entries]), sameList);
  // 工具行和 Space 记录的对应：成功的发消息、派活、加成员、回复外部只画 Space 那一行。
  const members = detail?.members;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 名字只用来核对收件人
  const matches = useMemo(() => matchSpaceTools(tools, events, tabKey, (key) => (key === COORD_TAB ? "协调 Agent" : members?.find((member) => member.agentId === key)?.name)), [tools, events, tabKey, members]);
  const sentBodies = useSameValue(matches.texts, sameMap);
  const flowEvents = useMemo(() => eventItems(events, tabKey, mailOfTask), [events, tabKey, mailOfTask]);
  const replyStages = model.replyStages;
  const unsent = useCallback((item: TrafficItem) => {
    const eventId = item.reply && (item.event.type === "external" || item.event.type === "reply") ? item.event.entry.eventId : undefined;
    return eventId !== undefined && replyStages.get(eventId)?.stage === "reply-failed";
  }, [replyStages]);
  const retryReply = useRetryReply(spaceId);
  const [openStore] = useState(createOpenStore);
  const items = useMemo(
    () => buildStream({ turns: entries, events: flowEvents, replaced: matches.replaced, coordinator: isCoordinator, mode, unsent }),
    [entries, flowEvents, matches.replaced, isCoordinator, mode, unsent],
  );
  // 切到这个标签时只挂流的末尾一段，更早的往上滚或定位过去才挂（见 use-timeline-tail.ts）。
  const tail = useTimelineTail(items);
  const mounted = useMemo(() => (tail.from > 0 ? items.slice(tail.from) : items), [items, tail.from]);
  // 消息流有新内容时贴底：轮次和事件任一变化。
  const contentVersion = useMemo(() => ({ entries, flowEvents }), [entries, flowEvents]);
  const stick = useStickToBottom(contentVersion);
  // 新增工具、回复等结构时，沿用未变化的用户输入历史。
  const historyRef = useRef<string[]>([]);
  const inputHistory = useMemo(() => {
    const next = userInputHistory(transcript.messages);
    if (!sameStringList(historyRef.current, next)) historyRef.current = next;
    return historyRef.current;
  }, [transcript.messages]);
  const dockTranscript = useMemo<SpaceDockTranscript>(
    () => ({ sessionRecord, isStreaming: live.isStreaming, isAborting: live.isAborting, isCompacting: transcript.isCompacting, inputHistory }),
    [sessionRecord, live.isStreaming, live.isAborting, transcript.isCompacting, inputHistory],
  );
  const workspaceRoot = sessionRecord?.meta.workspaceRoot;
  const archived = detail?.space.state === "archived";

  useEffect(() => retain(sessionId), [retain, sessionId]);
  // 页面挂载、刷新、重连（连接状态变化）、或这个会话刚进入「等你决定」时，按会话取回仍在等的审批：
  // 否则只剩持久化的「运行中」，看不到可以答复的卡。取回的卡来自 Host 当前的待答列表，答过的不会回来。
  const restoreApprovals = runtime.restoreApprovals;
  const ownStatus = isCoordinator ? detail?.coordinator.status : info?.member?.status;
  const awaitingDecision = ownStatus === "awaiting-decision";
  const memberConnection = info?.member?.remote?.connection;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在这几个条件变化时取回
  useEffect(() => {
    void restoreApprovals?.(sessionId).catch((error: unknown) => console.error("Failed to restore space session approvals", error));
  }, [restoreApprovals, sessionId, awaitingDecision, memberConnection]);
  const unread = useSessionLocalState(localStore, sessionId, (state) => state.unread);
  useEffect(() => { if (unread) markRead(sessionId); }, [unread, markRead, sessionId]);

  const highlight = useSpaceView((state) => selectSpaceUi(state, spaceId).highlight);
  // 每个高亮请求（nonce）只找一次，而且要等内容读好：刚打开的标签这时消息流还没画出来。
  const located = useRef<number | undefined>(undefined);
  // 滚动帧不随 highlight 变化取消：高亮被清掉早于这一帧时，目标在视口外也要滚过去。只在换了新请求或卸载时取消。
  const scrollFrame = useRef(0);
  const loading = !sessionRecord && cell?.status !== "error";
  const settled = !loading && model.messages.status !== "loading" && model.board.status !== "loading";
  // biome-ignore lint/correctness/useExhaustiveDependencies: 依赖 nonce 而不是整个 highlight 对象
  useEffect(() => {
    if (!settled || !highlight || highlight.kind !== "message" || located.current === highlight.nonce) return;
    // 派活时自动发的信落到派活那一行。目标在收起的行里时先展开，在没挂载的那一段里时先挂上，之后再找它。
    const merged = mailLinks.get(highlight.id);
    const found = locateEvent(items, merged === undefined ? highlight.id : `task:${merged}`);
    if (found) openStore.open(found.open);
    // 刚挂上的块要等它进了 DOM 再滚：最多多等两帧。
    let frames = found && tail.reveal(topLevelKey(found)) ? 3 : 1;
    const selector = `[data-event-key="${CSS.escape(found?.domKey ?? highlight.id)}"]`;
    // 展开会让内容变高、触发贴底跟随，会把下面的平滑滚动顶回底部：先停掉贴底。
    if (found) stick.release();
    window.cancelAnimationFrame(scrollFrame.current);
    const seek = () => {
      const target = stick.scrollRef.current?.querySelector(selector);
      if (!target && --frames > 0) { scrollFrame.current = window.requestAnimationFrame(seek); return; }
      located.current = highlight.nonce;
      if (target) target.scrollIntoView({ block: "center", behavior: "smooth" });
      else viewActions.clearHighlight(spaceId);
    };
    scrollFrame.current = window.requestAnimationFrame(seek);
  }, [highlight?.nonce, spaceId, settled]);
  useEffect(() => () => window.cancelAnimationFrame(scrollFrame.current), []);

  const hasEarlierTurns = transcript.historyBefore !== null && transcript.historyBefore > 1;
  const hasEarlierEvents = model.nextBefore !== undefined;
  // 读上一页：会话的一页和 Space 事件的一页一起读。哪一边读失败、或读回来没并进去，都算没读到。
  const readPage = useCallback(async () => {
    const jobs: Promise<boolean>[] = [];
    if (hasEarlierTurns) jobs.push(loadEarlier(sessionStore, sessionId));
    if (hasEarlierEvents) jobs.push(actions?.loadEarlier() ?? Promise.resolve(false));
    const results = await Promise.allSettled(jobs);
    return results.length > 0 && results.every((result) => result.status === "fulfilled" && result.value);
  }, [hasEarlierTurns, hasEarlierEvents, sessionStore, sessionId, actions]);
  const streamRef = useRef<HTMLDivElement | null>(null);
  // 往上滚到接近顶部时接上更早的内容（见 use-earlier-on-scroll.ts）。
  const earlier = useEarlierOnScroll({
    scrollRef: stick.scrollRef, streamRef, shown: items.length, from: tail.from, showEarlier: tail.showEarlier,
    hasEarlier: hasEarlierTurns || hasEarlierEvents, readPage, onScroll: stick.onScroll,
  });
  useTrimAtBottom(stick.scrollRef, streamRef, earlier.loading || stick.awayFromBottom || highlight ? undefined : tail.trimKey, tail.trim);
  const retry = () => { void projection?.bridge?.refreshRelated(sessionId); };

  // 输入框在 `SpaceFileScope` 外面（那里换掉了运行目标），草稿附件的预览直接交给这个标签的右栏。
  const previewDraftAttachment = useCallback((attachment: ComposerAttachment, keep = false) => {
    const { beginFileOpen } = spaceRightPanel(spaceId, tabKey).getValue();
    const open = beginFileOpen(`composer-attachment:${attachment.id}`, keep);
    if (open) openAttachmentPreview(open, attachment);
  }, [spaceId, tabKey]);

  const nothingYet = turns.length === 0 && flowEvents.length === 0 && !live.isStreaming;
  const spaceFeedFailed = model.messages.status === "error" ? model.messages.message : null;
  const member = info?.member ?? null;
  // 远程成员连不上：读不到过程是预期的，写「连不上」，不写读取失败。
  const offline = member?.remote?.connection !== undefined && member.remote.connection !== "online";

  const receivedBodies = noticeIndex.bodies;
  const message = messages.at(-1);
  const last = live.blocks.at(-1);
  const liveTail = useMemo(() => {
    // 恢复时同一轮的落盘块可能占用了原来的 key，合并层会给新块加 :live。
    if (!live.tailGroup || !message || !last || message.sourceSeq !== undefined || message.kind !== last.kind
      || (message.id !== last.id && message.id !== last.id + ":live")) return undefined;
    return { store: runtime.liveRuns, sessionId, group: live.tailGroup, message };
  }, [message, last, live.tailGroup, runtime.liveRuns, sessionId]);
  const streamContext = useMemo(
    () => ({ spaceId, tabKey, sessionId, workspaceRoot, mode, lastTurnId, received: receivedBodies, sent: sentBodies, retryReply, liveTail }),
    [spaceId, tabKey, sessionId, workspaceRoot, mode, lastTurnId, receivedBodies, sentBodies, retryReply, liveTail],
  );
  const current = lastTurnId ? entries.get(lastTurnId) : undefined;
  const running = (ownStatus === "working" || live.isStreaming) && !awaitingDecision && !live.isAborting && !current?.pendingDecision;
  const step = current?.items[current.activityIndex];
  const hidden = step?.kind === "process" && (matches.replaced.has(step) || (isCoordinator && mode === "balanced" && step.closing));
  const activity = running && !hidden ? step?.key ?? null : null;

  return (
    <section className="flex h-full min-h-0 flex-col bg-surface" aria-label={`${info?.name ?? "对话"}的对话`}>
      <SpaceReplyAnnotations
        key={sessionId}
        sessionId={sessionId}
        localStore={localStore}
        messages={messages}
        scrollContainerRef={stick.scrollRef}
        readOnly={archived || offline || !info}
        inputLocked={live.isStreaming && !(isCoordinator && isLocalSession(sessionId))}
        textOnly={!isLocalSession(sessionId) || hasNarrowInput(info?.agentId) || Boolean(member && isRemoteMember(member))}
      >
      <SpaceFileScope spaceId={spaceId} tabKey={tabKey} sessionId={sessionId} record={sessionRecord} messages={transcript.messages}>
        <div className="relative min-h-0 flex-1">
          <div ref={stick.scrollRef} className={SCROLL_CLASS} onScroll={earlier.onScroll} onWheel={earlier.onWheel} onKeyDown={earlier.onKeyDown} aria-label="对话消息">
            <div ref={stick.contentRef} className={nothingYet && isCoordinator && detail ? "h-full" : STACK_CLASS}>
              {member ? <div className={BREAKOUT_CLASS}><MemberHeader spaceId={spaceId} member={member} sessionWorkspaceRoot={workspaceRoot} sessionWorkspaceResolved={sessionRecord !== null} /></div> : null}
              {member ? <div className={BREAKOUT_CLASS}><WorktreeLine spaceId={spaceId} member={member} /></div> : null}
              {earlier.failed ? (
                <p role="alert" className={NOTE_CLASS}>更早的消息读取失败 <Button variant="ghost" size="xs" onClick={earlier.retry}>重试</Button></p>
              ) : tail.from > 0 || hasEarlierTurns || hasEarlierEvents ? (
                // 前面还有内容时这一行一直占着位置：读的时候才出现的话，停在顶部的内容会被它顶一下。
                <p role={earlier.loading ? "status" : undefined} className="m-0 flex h-4 items-center justify-center gap-1.5 text-act-xs leading-4 text-text-faint">
                  {earlier.loading ? <><LoaderCircle className="animate-spin" size={12} aria-hidden="true" />正在加载更早消息…</> : null}
                </p>
              ) : null}
              {spaceFeedFailed ? (
                <p role="alert" className={NOTE_CLASS}>读取失败：{spaceFeedFailed} <Button variant="ghost" size="xs" onClick={() => actions?.retry()}>重试</Button></p>
              ) : null}
              {cell?.status === "error" ? (
                <p role="alert" className={NOTE_CLASS}>读取失败：{offline ? "连不上" : cell.error ?? "未知错误"} <Button variant="ghost" size="xs" onClick={retry}>重试</Button></p>
              ) : loading ? (
                <p role="status" className={NOTE_CLASS}>加载中…</p>
              ) : nothingYet && model.messages.status === "loading" ? (
                <p role="status" className={NOTE_CLASS}>加载中…</p>
              ) : nothingYet ? (
                isCoordinator && detail ? <SpaceBlank spaceId={spaceId} detail={detail} readOnly={archived === true} />
                  : <p className="m-0 px-1 py-6 text-center text-act-sm text-text-faint">在这个 Space 里还没有交给 {info?.name ?? "它"} 的事。</p>
              ) : (
                <OpenStoreContext.Provider value={openStore}>
                  <div ref={streamRef} className="flex min-w-0 flex-col gap-2">
                    <CurrentActivity.Provider value={activity}>
                      <SessionStream context={streamContext} items={mounted} trimKey={tail.trimKey} />
                    </CurrentActivity.Provider>
                    {isCoordinator && live.isStreaming && !archived && isLocalSession(sessionId) ? (
                      <CoordinatorSteers sessionId={sessionId} localStore={localStore} runtime={runtime.queue} onOpenAttachmentPreview={previewDraftAttachment} />
                    ) : null}
                    {running && !activity ? <RunningTail /> : null}
                  </div>
                </OpenStoreContext.Provider>
              )}
            </div>
          </div>
          {stick.awayFromBottom ? <ScrollToBottomButton onClick={stick.scrollToBottom} /> : null}
        </div>
      </SpaceFileScope>
      <SpaceDock spaceId={spaceId} tabKey={tabKey} sessionId={sessionId} runtime={runtime} transcript={dockTranscript} onSent={stick.scrollToBottom} onOpenAttachmentPreview={previewDraftAttachment} />
      </SpaceReplyAnnotations>
    </section>
  );
}
