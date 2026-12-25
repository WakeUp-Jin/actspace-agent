import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComposerAttachment } from "@actspace/shared";
import { SessionProjectionScope, useOptionalSessionProjection } from "../../../session";
import { useSessionTranscript } from "../../../session/use-session-transcript";
import { useSessionLocalState } from "../../../session/session-local-store";
import { loadEarlier } from "../../../session/session-pages";
import { useSideChatRuntime, type SideChatRuntimeValue } from "../../right-panel/side-chat/side-chat-runtime";
import { groupMessagesIntoTurns } from "../../conversation/turns";
import { useStickToBottom } from "../../conversation/use-stick-to-bottom";
import { useTurnEndAnnouncement } from "../../conversation/use-turn-announcement";
import { ScrollToBottomButton } from "../../ScrollToBottomButton";
import { Button } from "../../ui/Button";
import { SpaceEventBlock } from "../blocks/SpaceEventBlock";
import { TimeDivider } from "../blocks/TimeDivider";
import { COORD_TAB, buildEvents, conversationEvents, dispatchMailLinks, tabInfo, type TabKey } from "../model/space-selectors";
import { EMPTY_NOTICE_INDEX, indexSpaceNotices } from "../model/space-notices";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import { selectSpaceUi, useSpaceView, viewActions } from "../model/view-store";
import { SpaceDock } from "./SpaceDock";
import { MemberHeader, WorktreeLine } from "./MemberHeader";
import { SpaceBlank } from "./SpaceBlank";
import { SpaceEmptyMember } from "./SpaceEmptyMember";
import { SpaceFileScope } from "./SpaceFileScope";
import { SpaceTurn } from "./SpaceTurn";
import { openAttachmentPreview } from "../../conversation/open-attachment-preview";
import { spaceRightPanel } from "../model/space-right-panel";
import { BREAKOUT_CLASS, NOTE_CLASS, SCROLL_CLASS, STACK_CLASS } from "./session-styles";
import { buildTimeline, joinsPreviousRow } from "./space-timeline";

const noop = () => {};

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

function SpaceSessionBody({ spaceId, tabKey, sessionId, runtime }: { spaceId: string; tabKey: TabKey; sessionId: string; runtime: SideChatRuntimeValue }) {
  const { localStore, sessionStore, retain, markRead } = runtime;
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);
  const detail = model.detail;
  const info = detail ? tabInfo(detail, tabKey) : null;
  const projection = useOptionalSessionProjection();
  const cell = projection?.sessionId === sessionId ? projection.cell : null;
  const transcript = useSessionTranscript(runtime, sessionId, undefined);
  const { sessionRecord, live } = transcript;
  // Space 里读到的信、结果通知、外部消息（`taskKind: "space"` 通知）由输入行和「任务」卡代替，不在这里再画一遍。
  const turns = useMemo(() => groupMessagesIntoTurns(transcript.messages, { hideSpaceNotices: true }), [transcript.messages]);
  useTurnEndAnnouncement(sessionId, live.isStreaming, turns);
  // 「信的原文」索引：每次流式片段都换 messages，但只需要扫新增的那几条。
  const noticeIndexRef = useRef(EMPTY_NOTICE_INDEX);
  const noticeIndex = useMemo(() => {
    noticeIndexRef.current = indexSpaceNotices(noticeIndexRef.current, transcript.messages);
    return noticeIndexRef.current;
  }, [transcript.messages]);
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
  const timeline = useMemo(() => buildTimeline(turns, events), [turns, events]);
  const lastTurnKey = useMemo(() => {
    for (let index = timeline.length - 1; index >= 0; index -= 1) {
      const item = timeline[index];
      if (item?.kind === "turn") return item.key;
    }
    return null;
  }, [timeline]);
  const stick = useStickToBottom(timeline);
  const workspaceRoot = sessionRecord?.meta.workspaceRoot;
  const archived = detail?.space.state === "archived";
  const [earlierLoading, setEarlierLoading] = useState(false);

  useEffect(() => retain(sessionId), [retain, sessionId]);
  // 页面挂载、刷新、重连（连接状态变化）、或这个会话刚进入「等你决定」时，按会话取回仍在等的审批：
  // 否则只剩持久化的「运行中」，看不到可以答复的卡。取回的卡来自 Host 当前的待答列表，答过的不会回来。
  const restoreApprovals = runtime.restoreApprovals;
  const awaitingDecision = (tabKey === COORD_TAB ? detail?.coordinator.status : info?.member?.status) === "awaiting-decision";
  const memberConnection = info?.member?.remote?.connection;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在这几个条件变化时取回
  useEffect(() => {
    void restoreApprovals?.(sessionId).catch((error: unknown) => console.error("Failed to restore space session approvals", error));
  }, [restoreApprovals, sessionId, awaitingDecision, memberConnection]);
  const unread = useSessionLocalState(localStore, sessionId, (state) => state.unread);
  useEffect(() => { if (unread) markRead(sessionId); }, [unread, markRead, sessionId]);

  const highlight = useSpaceView((state) => selectSpaceUi(state, spaceId).highlight);
  // 只在新的高亮请求（nonce）到来时找一次。
  // 滚动帧不随 highlight 变化取消：会展开的行（派活行、输入行、发出的信行）命中时会立刻清掉高亮，
  // 那次清除早于这一帧，如果在 effect 清理里取消，目标在视口外时就滚不过去。只在换了新请求或卸载时取消。
  const scrollFrame = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 依赖 nonce 而不是整个 highlight 对象
  useEffect(() => {
    if (!highlight || highlight.kind !== "message") return;
    const merged = mailLinks.get(highlight.id);
    const key = merged === undefined ? highlight.id : `task:${merged}`;
    const selector = `[data-event-key="${CSS.escape(key)}"]`;
    // 目标块已经在 DOM 里（只是收着），找到才停掉贴底：它命中时会展开，内容变高触发贴底跟随，会把下面的平滑滚动顶回底部。
    if (stick.scrollRef.current?.querySelector(selector)) stick.release();
    window.cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = window.requestAnimationFrame(() => {
      const target = stick.scrollRef.current?.querySelector(selector);
      if (target) target.scrollIntoView({ block: "center", behavior: "smooth" });
      else viewActions.clearHighlight(spaceId);
    });
  }, [highlight?.nonce, spaceId]);
  useEffect(() => () => window.cancelAnimationFrame(scrollFrame.current), []);

  const hasEarlierTurns = transcript.historyBefore !== null && transcript.historyBefore > 1;
  const hasEarlierEvents = model.nextBefore !== undefined;
  const requestEarlier = useCallback(() => {
    if (earlierLoading) return;
    setEarlierLoading(true);
    const jobs: Promise<unknown>[] = [];
    if (hasEarlierTurns) jobs.push(loadEarlier(sessionStore, sessionId));
    if (hasEarlierEvents) jobs.push(actions?.loadEarlier() ?? Promise.resolve());
    void Promise.allSettled(jobs).finally(() => setEarlierLoading(false));
  }, [earlierLoading, hasEarlierTurns, hasEarlierEvents, sessionStore, sessionId, actions]);
  const retry = () => { void projection?.bridge?.refreshRelated(sessionId); };

  // 输入框在 `SpaceFileScope` 外面（那里换掉了运行目标），草稿附件的预览直接交给这个标签的右栏。
  const previewDraftAttachment = useCallback((attachment: ComposerAttachment) => openAttachmentPreview(spaceRightPanel(spaceId, tabKey).getValue().openTab, attachment), [spaceId, tabKey]);

  const loading = !sessionRecord && cell?.status !== "error";
  const isCoordinator = tabKey === COORD_TAB;
  const nothingYet = timeline.length === 0 && !live.isStreaming;
  const spaceFeedFailed = model.messages.status === "error" ? model.messages.message : null;
  const member = info?.member ?? null;
  // 远程成员连不上：读不到过程是预期的，写「连不上」，不写读取失败。
  const offline = member?.remote?.connection !== undefined && member.remote.connection !== "online";

  return (
    <section className="flex h-full min-h-0 flex-col bg-surface" aria-label={`${info?.name ?? "对话"}的对话`}>
      <SpaceFileScope spaceId={spaceId} tabKey={tabKey} sessionId={sessionId} record={sessionRecord} messages={transcript.messages}>
        <div className="relative min-h-0 flex-1">
          <div ref={stick.scrollRef} className={SCROLL_CLASS} onScroll={stick.onScroll} aria-label="对话消息">
            <div ref={stick.contentRef} className={nothingYet && isCoordinator && detail ? "h-full" : STACK_CLASS}>
              {member ? <div className={BREAKOUT_CLASS}><MemberHeader spaceId={spaceId} member={member} /></div> : null}
              {member ? <div className={BREAKOUT_CLASS}><WorktreeLine spaceId={spaceId} member={member} /></div> : null}
              {hasEarlierTurns || hasEarlierEvents ? (
                <Button variant="ghost" size="xs" className="self-center" busy={earlierLoading} disabled={earlierLoading} onClick={requestEarlier}>
                  {earlierLoading ? "正在加载…" : "加载更早的"}
                </Button>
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
              ) : timeline.map((item, index) => {
                switch (item.kind) {
                  case "divider": return <TimeDivider key={item.key} at={item.at} />;
                  case "event": {
                    const { event } = item;
                    const block = (
                      <SpaceEventBlock
                        event={event}
                        spaceId={spaceId}
                        tabKey={tabKey}
                        fullText={event.type === "mail" ? noticeIndex.bodies.get(event.entry.id) : undefined}
                        mailKey={event.type === "dispatch" ? mailOfTask.get(event.task.id) : undefined}
                      />
                    );
                    // 连续派的几条挨在一起：抵掉块之间的间距。
                    return joinsPreviousRow(timeline[index - 1], item) && isCoordinator ? <div key={item.key} className="-mt-3">{block}</div> : <div key={item.key} className="contents">{block}</div>;
                  }
                  case "turn":
                    return (
                      <SpaceTurn
                        key={item.key}
                        turn={item.turn}
                        isActive={live.isStreaming && item.key === lastTurnKey}
                        isLatest={item.key === lastTurnKey}
                        sessionId={sessionId}
                        workspaceRoot={workspaceRoot}
                        setTurnElement={noop}
                      />
                    );
                  default: return null;
                }
              })}
            </div>
          </div>
          {stick.awayFromBottom ? <ScrollToBottomButton onClick={stick.scrollToBottom} /> : null}
        </div>
      </SpaceFileScope>
      <SpaceDock spaceId={spaceId} tabKey={tabKey} sessionId={sessionId} runtime={runtime} transcript={transcript} onSent={stick.scrollToBottom} onOpenAttachmentPreview={previewDraftAttachment} />
    </section>
  );
}
