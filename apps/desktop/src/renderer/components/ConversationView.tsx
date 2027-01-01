import { useRunTargetContext } from "../target/run-target-context";
import { useSessionBrowse } from "../session/SessionBrowseContext";
import { LoaderCircle } from "lucide-react";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ComposerAttachment, ContextState, ContextUsageSnapshot } from "@actspace/shared";
import { ResponseAnnotationContext, annotatableMessageIds } from "./messages/response-annotation-context";
import { ResponseSelectionMenu } from "./messages/ResponseSelectionMenu";
import { ResponseAnnotationCommentPopover } from "./messages/ResponseAnnotationCommentPopover";
import { ResponseAnnotationHighlights } from "./messages/ResponseAnnotationHighlights";
import { useResponseAnnotationState } from "./messages/useResponseAnnotationState";
import type { ComposerReviewSummary } from "./Composer";
import type { ConversationTurnNavigationItem } from "./ConversationTurnRail";
import { ScrollToBottomButton } from "./ScrollToBottomButton";
import { useRightPanel } from "./right-panel/RightPanelContext";
import { BackgroundTaskLinkContext } from "./messages/BashRunBlock";
import { SubagentOrdinalContext, SubagentStatusContext } from "./messages/subagent-status-context";
import { PluginEditOutcomeContext } from "./messages/plugin-edit-outcome-context";
import { pluginEditOutcomes, type PluginEditOutcome } from "./messages/plugin-edit-model";
import { subagentOrdinalByAgent, subagentStatusByAgent, type SubagentCardStatus } from "@actspace/client/sessions";
import { CompactionRetryContext } from "./messages/CompactCommandBlock";
import type { SessionMainView } from "./SessionViewToggle";
import { TrajectoryView } from "./lazy-pages";
import { useOptionalProjectionTarget, useProjectionSelect } from "../session";
import { sameStringList, useTranscriptMessages, useTranscriptSelect } from "../session/transcript-context";
import { sameSessionView, selectSessionView, type SessionProjectionView } from "./workbench/projection-view";
import { useActiveSession } from "../session/active-session-context";
import { useComposerContext } from "./composer/composer-context";
import { ConversationComposerSlot } from "./conversation/ConversationComposerSlot";
import { useConversationScroll } from "./conversation/use-conversation-scroll";
import { TurnNavigator } from "./conversation/TurnNavigator";
import { TurnView } from "./conversation/TurnView";
import { InlineSteers } from "./conversation/InlineSteers";
import { PinnedTurnPrompt } from "./conversation/PinnedTurnPrompt";
import { createTurnNavigationItems, groupMessagesIntoTurns, userInputHistory } from "./conversation/turns";
import { TurnEditContext } from "./conversation/turn-edit-context";
import { useTurnEditing } from "./conversation/use-turn-editing";
import { useTurnEndAnnouncement } from "./conversation/use-turn-announcement";
import { isQueueEmpty } from "../session/message-queue";
import { useWorkspaceFileLinks } from "./conversation/use-workspace-file-links";
import { openAttachmentPreview as openAttachmentPreviewTab } from "./conversation/open-attachment-preview";
import { useDraftAgentId } from "../session/draft-agent-store";
import { useAgent } from "./space/model/use-roster";
import { useSpaceNav } from "./space/nav/space-nav-context";
import { AgentSessionBanner } from "./space/roster/AgentSessionBanner";
import { engineOfAgent, engineOfAgentId, hasNarrowInput } from "./space/roster/engine-agent";
import { GrownAgentCard } from "./space/roster/GrownAgentCard";
import { NewSessionAgentChip, NewSessionHero, newSessionPlaceholder } from "./space/roster/NewSessionAgentPicker";

/** Harness 工程师的运行记录：能看，不能在里面继续对话。 */
const HARNESS_ENGINEER_READ_ONLY = "这是 Harness 工程师的运行记录";
const DELETED_AGENT_READ_ONLY = "这个 Agent 已被删除，会话只读";
const CONVERSATION_SHELL_CLASS =
  "conversation-shell grid h-full min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] bg-surface pt-[var(--window-chrome-strip-height)]";
const MESSAGE_VIEWPORT_CLASS = "conversation-message-viewport relative col-start-1 row-start-1 min-h-0 min-w-0";
const MESSAGE_SCROLL_CLASS = "message-scroll h-full min-h-0 overflow-auto bg-surface pb-6 [scrollbar-gutter:stable_both-edges]";
const MESSAGE_SCROLL_INITIAL_CLASS =
  "message-scroll message-scroll-initial h-full min-h-0 overflow-auto bg-surface pb-6 [scrollbar-gutter:stable_both-edges]";
const MESSAGE_COLUMN_WIDTH_CLASS = "w-[min(calc(100%_-_var(--conversation-inline-padding)_*_2),var(--conversation-content-width))]";
const MESSAGE_STACK_CLASS =
  `message-stack mx-auto flex min-w-0 ${MESSAGE_COLUMN_WIDTH_CLASS} flex-col gap-7 pb-7`;
// Composer 只挂一处（16 T14）：空会话时这一格叠在消息区上、居中显示（滚动与留白和原来放在消息区里时相同）；
// 有消息后回到底部一行。切换只换两层 div 的 class，Composer 不重新挂载，焦点和输入法状态都还在。
const INITIAL_COMPOSER_SCROLL_CLASS =
  "initial-composer-scroll relative col-start-1 row-start-1 h-full min-h-0 min-w-0 overflow-auto bg-surface pb-6 [scrollbar-gutter:stable_both-edges]";
const INITIAL_COMPOSER_STAGE_CLASS =
  "initial-composer-stage flex h-full min-h-[420px] flex-col items-center justify-center px-[var(--conversation-inline-padding)]";
const COMPOSER_ZONE_CLASS = "composer-zone col-start-1 row-start-2 grid min-w-0 w-full gap-3 overflow-visible pb-5";
const selectLineage = (cell: import("@actspace/client/sessions").ClientSessionCell | null): unknown => cell?.snapshot?.lineage ?? null;
const selectOwnerAgentId = (cell: import("@actspace/client/sessions").ClientSessionCell | null): string | null => cell?.snapshot?.ownerAgentId ?? null;

export function ConversationView({
  contextSnapshot,
  contextState,
  durableSurfaceMessageCount,
  composerPhase,
  isSessionReady = true,
  reviewSummary,
  onOpenReview,
  activeView = "chat",
  permissionControl,
  focusRequest = 0,
}: {
  /** 与投影合并后的上下文用量（WorkbenchLayout 计算）。 */
  contextSnapshot: ContextUsageSnapshot | null;
  contextState?: ContextState | null;
  /** Durable Surface count from ClientSessionStore; prevents the composer from treating a stale local list as blank. */
  durableSurfaceMessageCount?: number;
  /** Session-owned phase from ClientSessionStore; local message length is only a fallback for isolated tests. */
  composerPhase?: "blank" | "engaging" | "active";
  isSessionReady?: boolean;
  reviewSummary?: ComposerReviewSummary | null;
  onOpenReview?: () => void;
  activeView?: SessionMainView;
  permissionControl?: ReactNode;
  /** 返回整页设置后，通过已有 Composer 聚焦通道恢复键盘入口。 */
  focusRequest?: number;
}) {
  const { sessionId, isStreaming, isAborting, sendScrollRequestId, composerFocusRequestId, onAbort, onRetryCompaction, onResendTurn, readTaskSnapshot } = useActiveSession();
  const messages = useTranscriptMessages();
  const { draftRestore, draftKey, readAnnotationDraft, writeAnnotationDraft, messageQueue } = useComposerContext();
  // 投影只订阅派生出的小块（见 workbench/projection-view.ts）：流式时 cell 每帧换一次，这几个值几乎不变。
  const projectionTarget = useOptionalProjectionTarget();
  const projectionMatches = projectionTarget !== null && projectionTarget.sessionId !== null && (sessionId === null || sessionId === undefined || projectionTarget.sessionId === sessionId);
  const projectionView = useProjectionSelect<SessionProjectionView | null>(selectSessionView, sameSessionView, projectionMatches ? undefined : null);
  const lineage = useProjectionSelect(selectLineage, Object.is, projectionMatches ? undefined : null);
  const browse = useSessionBrowse();
  const { openRoster } = useSpaceNav();
  // 会话属于某个 Agent（一对一、自进化长出来的）：头部横幅、输入框占位、末尾的「长成了一个 Agent」卡。
  const ownerAgentId = useProjectionSelect(selectOwnerAgentId, Object.is, projectionMatches ? undefined : null) ?? null;
  const draftAgentId = useDraftAgentId();
  const ownerLookup = useAgent(sessionId ? ownerAgentId : draftAgentId);
  const placeholderAgent = ownerLookup.agent ?? null;
  // 名册确认这条会话的 Agent 已被删除：会话保留为只读，不能发送也不能编辑重发；读取中和读取失败不算已删除。
  const ownerDeleted = Boolean(sessionId && ownerAgentId) && ownerLookup.status === "missing";
  const { target, selectedWorkspaceRoot, readiness } = useRunTargetContext();
  const engineerRecord = projectionView?.harnessEngineer || (target.kind === "local" && target.harnessRun);
  const readOnlyReason = engineerRecord ? HARNESS_ENGINEER_READ_ONLY : ownerDeleted ? DELETED_AGENT_READ_ONLY : undefined;
  // 外部引擎会话（Claude Code、Codex）：输入框不放模型切换，没有编辑重发。
  // 服务器成员会话（本机上的那份副本）同样收窄；新建页上选了服务器 Agent 是一条远程会话，输入框照常。
  const isEngineSession = engineOfAgent(placeholderAgent) !== undefined || (sessionId ? hasNarrowInput(ownerAgentId) : engineOfAgentId(draftAgentId) !== undefined);
  // 14 S9：App 读页失败用 browse.messageError；投影 cell 的打开 / refresh 失败（bridge 重试用完前也会先显示）用 cell 的 status/error。
  const projectionError = projectionView?.status === "error" ? `会话同步失败：${projectionView.error ?? "未知错误"}` : null;
  // 15 S2：key 损坏时不去读页，也不给「重试」。
  const locatorError = target.kind === "invalid" ? "会话标识损坏，无法打开这个会话。" : null;
  const sessionError = locatorError ?? browse?.messageError ?? projectionError;
  const projectionBridge = projectionTarget?.bridge ?? null;
  const projectionSessionId = projectionTarget?.sessionId ?? null;
  const retrySession = useCallback(() => {
    if (browse) { browse.retryMessages(); return; }
    // 没有 App（单独挂 SessionProjectionProvider）时直接重新打开；失败会再次写进 cell。
    if (projectionBridge && projectionSessionId) void projectionBridge.open(projectionSessionId).catch(() => undefined);
  }, [browse, projectionBridge, projectionSessionId]);
  const projectedSurfaceMessageCount = projectionView?.surfaceMessageCount ?? 0;
  const projectedComposerPhase = projectionView?.composerPhase;
  const effectiveContextSnapshot = contextSnapshot ?? projectionView?.contextSnapshot ?? null;
  const turns = useMemo(() => groupMessagesIntoTurns(messages), [messages]);
  useTurnEndAnnouncement(sessionId, isStreaming, turns);
  // 来信卡片取发送方状态：内容没变时沿用同一个 Map，流式时不让每张来信卡片重渲染。
  const subagentStatusesRef = useRef<ReadonlyMap<string, SubagentCardStatus>>(new Map());
  const subagentStatuses = useMemo(() => {
    const next = subagentStatusByAgent(messages);
    const previous = subagentStatusesRef.current;
    if (next.size === previous.size && [...next].every(([id, status]) => previous.get(id) === status)) return previous;
    subagentStatusesRef.current = next;
    return next;
  }, [messages]);
  // 老来信没带发信人序号时，头像按它的派发卡片的序号取；同样内容没变时沿用同一个 Map。
  const subagentOrdinalsRef = useRef<ReadonlyMap<string, number>>(new Map());
  const subagentOrdinals = useMemo(() => {
    const next = subagentOrdinalByAgent(messages);
    const previous = subagentOrdinalsRef.current;
    if (next.size === previous.size && [...next].every(([id, ordinal]) => previous.get(id) === ordinal)) return previous;
    subagentOrdinalsRef.current = next;
    return next;
  }, [messages]);
  // 插件修改卡的最终结果（来自收件箱里的结果通知）：同样内容没变时沿用同一个 Map。
  const pluginEditOutcomesRef = useRef<ReadonlyMap<string, PluginEditOutcome>>(new Map());
  const pluginEditResults = useMemo(() => {
    const next = pluginEditOutcomes(messages);
    const previous = pluginEditOutcomesRef.current;
    if (next.size === previous.size && [...next].every(([id, outcome]) => previous.get(id)?.status === outcome.status && previous.get(id)?.content === outcome.content)) return previous;
    pluginEditOutcomesRef.current = next;
    return next;
  }, [messages]);
  // 输入历史只在用户消息变化时换新：输入框外壳靠它保持稳定，不随流式每帧重渲染。
  const inputHistory = useTranscriptSelect(userInputHistory, sameStringList);
  // Review 标签的「第 N 轮」：只有历史从头加载全了，已加载的用户轮次序号才是真实轮次。
  const turnNumbers = useMemo(() => {
    if (browse?.hasEarlier) return null;
    const numbers = new Map<string, number>();
    for (const turn of turns) if (turn.user) numbers.set(turn.id, numbers.size + 1);
    return numbers;
  }, [browse?.hasEarlier, turns]);
  const turnEditing = useTurnEditing({
    sessionId: sessionId ?? null, turns, lineage, onResendTurn: isEngineSession || readOnlyReason ? undefined : onResendTurn, readTaskSnapshot,
    busy: isStreaming || Boolean(messageQueue && (!isQueueEmpty(messageQueue.queue) || messageQueue.queue.paused)),
  });
  // 轮次导航项：每一项都没变时沿用同一个数组，流式时导航条不跟着每批文字重渲染。
  const turnNavigationItemsRef = useRef<ConversationTurnNavigationItem[]>([]);
  const turnNavigationItems = useMemo(() => {
    const next = createTurnNavigationItems(turns, isStreaming);
    const previous = turnNavigationItemsRef.current;
    if (next.length === previous.length && next.every((item, index) => item === previous[index])) return previous;
    turnNavigationItemsRef.current = next;
    return next;
  }, [isStreaming, turns]);
  const durableMessageCount = durableSurfaceMessageCount ?? (projectedSurfaceMessageCount > 0 ? projectedSurfaceMessageCount : messages.length);
  const hasConversationContent = durableMessageCount > 0 || messages.length > 0;
  const requestedComposerPhase = composerPhase ?? projectedComposerPhase;
  const resolvedComposerPhase = requestedComposerPhase === "blank" && hasConversationContent
    ? "active"
    : requestedComposerPhase ?? (durableMessageCount === 0 ? "blank" : "active");
  const projectionSessionReady = projectionView !== null && projectionView.status !== "error";
  const resolvedSessionReady = (projectedComposerPhase != null && projectedComposerPhase !== "blank") || isSessionReady || projectionSessionReady;
  const waitingForInitialList = browse?.listLoading && !resolvedSessionReady;
  const isInitialComposer = !browse?.messageLoading && !sessionError && !waitingForInitialList && resolvedSessionReady && resolvedComposerPhase === "blank" && !isStreaming;
  const messageScrollMounted = !(messages.length === 0 && (browse?.messageLoading || waitingForInitialList || sessionError));
  // 已加载的轮只挂载末尾一段（`conversation/mounted-turns.ts`）：下面从 `turns[mountedFrom]` 起渲染。
  const {
    bottomAnchorRef, scrollContainerRef, messageStackRef, isAwayFromBottom, overflowAnchor, mountedFrom, revealedBefore,
    turnNavigator, handleMessagesScroll, handleMessagesWheel, requestEarlier, jumpToPinnedTurn, navigateToTurn, isMessageHidden, revealMessage, scrollToBottom,
  } = useConversationScroll({
    sessionId, messages, turns, browse, turnNavigationItems, isInitialComposer, messageScrollMounted,
    sendScrollRequestId, startTurnEdit: turnEditing.start, turnEditActive: turnEditing.editing,
  });
  // 可批注的回复随 messages 变化；经 ref 读取，canAnnotate 保持稳定，选区监听不随每次流式刷新重挂。
  const annotatableIdsRef = useRef<ReadonlySet<string>>(new Set());
  annotatableIdsRef.current = useMemo(() => annotatableMessageIds(messages), [messages]);
  const canAnnotate = useCallback((messageId: string) => !readOnlyReason && annotatableIdsRef.current.has(messageId), [readOnlyReason]);
  const annotations = useResponseAnnotationState({ draftKey, draftRestore, readAnnotationDraft, writeAnnotationDraft, scrollContainerRef, canAnnotate, isMessageHidden, revealMessage });
  // 评论框保存 / 取消后把焦点还给 Composer：和上层的聚焦请求叠加成同一个递增 id。
  const [annotationFocusRequest, setAnnotationFocusRequest] = useState(0);
  const focusRequestId = composerFocusRequestId + annotationFocusRequest + focusRequest;
  const openedSubagentRuns = useRef(new Set<string>());
  const { openTab } = useRightPanel();
  const openContextTab = useCallback(() => openTab({ id: "context", kind: "context", title: "上下文" }), [openTab]);
  const openAttachmentPreview = useCallback((attachment: ComposerAttachment) => openAttachmentPreviewTab(openTab, attachment), [openTab]);

  const openSubagent = useCallback((agentId: string | undefined) => {
    if (sessionId) openTab({ id: "subagents", kind: "subagents", title: "子 Agent", sessionId, ...(agentId ? { focus: { agentId, view: "chat" as const, revision: Date.now() } } : {}) });
  }, [sessionId, openTab]);
  const openBackgroundTask = useCallback((taskId: string) => {
    if (sessionId) openTab({ id: "background-tasks", kind: "backgroundTasks", title: "后台任务", sessionId, focus: { taskId, revision: Date.now() } });
  }, [sessionId, openTab]);
  const openSubagentTrajectory = useCallback((agentId: string) => {
    if (sessionId) openTab({ id: "subagents", kind: "subagents", title: "子 Agent", sessionId, focus: { agentId, view: "trajectory", revision: Date.now() } });
  }, [sessionId, openTab]);
  const { openReadFile, openWorkspaceFile } = useWorkspaceFileLinks();
  useEffect(() => {
    const turn = turns.at(-1);
    if (!sessionId || !isStreaming || !turn?.messages.some((message) => message.kind === "agent")) return;
    const key = `${sessionId}:${turn.id}`;
    if (openedSubagentRuns.current.has(key)) return;
    openedSubagentRuns.current.add(key);
    openTab({ id: "subagents", kind: "subagents", title: "子 Agent", sessionId });
  }, [sessionId, turns, isStreaming, openTab]);

  const composerSlotProps = {
    contextSnapshot: effectiveContextSnapshot,
    contextState,
    onOpenAttachmentPreview: openAttachmentPreview,
    onExpandContext: openContextTab,
    responseAnnotations: annotations.drafts,
    onResponseAnnotationsChange: annotations.setDrafts,
    responseAnnotationNotice: annotations.notice,
    inputHistory,
    focusRequestId,
    permissionControl,
    readOnlyReason,
    placeholder: placeholderAgent ? newSessionPlaceholder(placeholderAgent) : undefined,
    engine: isEngineSession,
  };

  if (!messageScrollMounted) {
    return <main className={CONVERSATION_SHELL_CLASS}><p role={sessionError ? 'alert' : 'status'} className="px-5 py-4 text-act-sm leading-5 text-text-muted">
      {sessionError ?? (browse?.messageLoading ? '正在加载消息…' : '正在加载会话…')}
      {sessionError && !locatorError && <button type="button" onClick={retrySession}>重试</button>}
    </p></main>;
  }
  return (
    <ResponseAnnotationContext.Provider value={annotations.contextValue}>
    <CompactionRetryContext.Provider value={readOnlyReason ? undefined : onRetryCompaction}>
    <BackgroundTaskLinkContext.Provider value={openBackgroundTask}>
    <SubagentStatusContext.Provider value={subagentStatuses}>
    <SubagentOrdinalContext.Provider value={subagentOrdinals}>
    <PluginEditOutcomeContext.Provider value={pluginEditResults}>
    <main className={CONVERSATION_SHELL_CLASS}>
      <ResponseSelectionMenu
        scrollContainerRef={scrollContainerRef}
        canAnnotate={canAnnotate}
        onAddAnnotation={annotations.contextValue.addDraft}
      />
      <ResponseAnnotationCommentPopover
        scrollContainerRef={scrollContainerRef}
        onClose={() => setAnnotationFocusRequest((current) => current + 1)}
      />
      <div className={MESSAGE_VIEWPORT_CLASS}>
        <div
          className={activeView === "trajectory" ? "hidden" : "block h-full min-h-0"}
          aria-hidden={activeView === "trajectory"}
        >
          <section
            ref={scrollContainerRef}
            onScroll={handleMessagesScroll}
            onWheel={handleMessagesWheel}
            style={{ overflowAnchor }}
            className={isInitialComposer ? MESSAGE_SCROLL_INITIAL_CLASS : MESSAGE_SCROLL_CLASS}
            aria-label="会话消息"
          >
              {browse?.messageLoading && <p role="status" className="px-5 py-3 text-act-sm leading-5 text-text-muted">正在加载消息…</p>}
              {sessionError && <p role="alert" className="px-5 py-3 text-act-sm leading-5 text-text-muted">{sessionError}{locatorError ? null : <> <button type="button" onClick={retrySession}>重试</button></>}</p>}
              {/* 更早一页的状态接在已加载的第一轮上面：前面还有没挂载的轮时不显示。 */}
              {browse?.earlierLoading && mountedFrom === 0 && <p role="status" className="flex items-center justify-center gap-1.5 py-2 text-act-xs leading-4 text-text-faint"><LoaderCircle className="animate-spin" size={12} aria-hidden="true" />正在加载更早消息…</p>}
              {browse?.earlierError && mountedFrom === 0 && <p role="alert" className="px-5 text-act-xs leading-4 text-text-muted">{browse.earlierError} <button type="button" onClick={requestEarlier}>重试</button></p>}
              {isInitialComposer ? null : sessionId ? (
                <AgentSessionBanner sessionId={sessionId} agentId={ownerAgentId} onOpenRoster={openRoster} className="mb-4" />
              ) : null}
              {isInitialComposer ? null : (
                <TurnEditContext.Provider value={turnEditing.value}>
                <div ref={messageStackRef} className={MESSAGE_STACK_CLASS}>
                  {turns.slice(mountedFrom).map((turn, offset) => {
                    const turnIndex = mountedFrom + offset;
                    return (
                      <TurnView
                        key={turn.id}
                        turn={turn}
                        isActive={isStreaming && turnIndex === turns.length - 1}
                        isLatest={turnIndex === turns.length - 1}
                        sessionId={sessionId}
                        workspaceRoot={selectedWorkspaceRoot}
                        turnNumber={turnNumbers?.get(turn.id)}
                        setTurnElement={turnNavigator.setTurnElement}
                        onOpenAttachmentPreview={openAttachmentPreview}
                        onOpenSubagent={openSubagent}
                        onOpenReadFile={openReadFile}
                        onOpenWorkspaceFile={openWorkspaceFile}
                        editable={turnEditing.editableTurnIds.has(turn.id)}
                        allowFork={!engineerRecord}
                        dim={turnEditing.dimOf(turnIndex)}
                        leaving={turnEditing.leaving}
                        revealed={turnIndex < revealedBefore}
                      />
                    );
                  })}
                  {sessionId && messageQueue?.inlineSteers ? (
                    <InlineSteers sessionId={sessionId} controls={messageQueue} onOpenAttachmentPreview={openAttachmentPreview} disabled={Boolean(readOnlyReason) || readiness.state !== "ready"} />
                  ) : null}
                  {sessionId ? <GrownAgentCard sessionId={sessionId} onOpenRoster={openRoster} /> : null}
                  <div ref={bottomAnchorRef} aria-hidden="true" />
                </div>
                </TurnEditContext.Provider>
              )}
          </section>

          {isInitialComposer || turnEditing.editing ? null : (
            <PinnedTurnPrompt getTurnElement={turnNavigator.getTurnElement} scrollRef={scrollContainerRef} turns={turns} mountedFrom={mountedFrom} className={MESSAGE_COLUMN_WIDTH_CLASS} onJump={jumpToPinnedTurn} />
          )}
          <TurnNavigator
            items={turnNavigationItems}
            numbered={turnNumbers !== null}
            visible={turnNavigator.railVisible}
            activeTurn={turnNavigator.activeTurn}
            onNavigate={navigateToTurn}
          />
          {isAwayFromBottom ? <ScrollToBottomButton onClick={scrollToBottom} /> : null}
        </div>
        {activeView === "trajectory" ? <div className="flex h-full min-h-0 flex-col">
          {/* 「停止」放在轨迹工具栏最右侧（DSH 工具栏只有 32px，不再单独占一行）。 */}
          <div className="min-h-0 flex-1"><Suspense fallback={null}><TrajectoryView onAbort={isStreaming ? onAbort : undefined} isAborting={isAborting} onOpenSubagent={openSubagentTrajectory} /></Suspense></div>
        </div> : null}
      </div>
      {/* 放在消息区之后：React 按树序挂 ref 并跑 layout effect，放前面时首帧拿不到 scrollContainerRef。 */}
      <ResponseAnnotationHighlights messages={messages} scrollContainerRef={scrollContainerRef} />

      {resolvedSessionReady ? (
        <div className={isInitialComposer ? INITIAL_COMPOSER_SCROLL_CLASS : COMPOSER_ZONE_CLASS} style={activeView === "trajectory" ? { display: "none" } : undefined} aria-hidden={activeView === "trajectory"}>
          <div className={isInitialComposer ? INITIAL_COMPOSER_STAGE_CLASS : "contents"}>
            {isInitialComposer && !sessionId ? <NewSessionHero className="mb-6" /> : null}
            <ConversationComposerSlot
              surface={isInitialComposer ? "initial" : "followup"}
              initialLeading={isInitialComposer && !sessionId ? <NewSessionAgentChip /> : undefined}
              {...composerSlotProps}
              reviewSummary={isInitialComposer ? undefined : reviewSummary}
              onOpenReview={isInitialComposer ? undefined : onOpenReview}
            />
          </div>
        </div>
      ) : null}
    </main>
    </PluginEditOutcomeContext.Provider>
    </SubagentOrdinalContext.Provider>
    </SubagentStatusContext.Provider>
    </BackgroundTaskLinkContext.Provider>
    </CompactionRetryContext.Provider>
    </ResponseAnnotationContext.Provider>
  );
}
