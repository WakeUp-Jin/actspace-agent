import { useRunTargetContext } from "../target/run-target-context";
import { useSessionBrowse } from "../session/SessionBrowseContext";
import { LoaderCircle } from "lucide-react";
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, WheelEvent as ReactWheelEvent } from "react";
import type { ComposerAttachment, ContextState, ContextUsageSnapshot } from "@actspace/shared";
import { ResponseAnnotationContext, annotatableMessageIds } from "./messages/response-annotation-context";
import { ResponseSelectionMenu } from "./messages/ResponseSelectionMenu";
import { ResponseAnnotationCommentPopover } from "./messages/ResponseAnnotationCommentPopover";
import { ResponseAnnotationHighlights } from "./messages/ResponseAnnotationHighlights";
import { useResponseAnnotationState } from "./messages/useResponseAnnotationState";
import type { ComposerReviewSummary } from "./Composer";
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
import { TurnNavigator, useTurnNavigator } from "./conversation/TurnNavigator";
import { TurnView } from "./conversation/TurnView";
import { PinnedTurnPrompt } from "./conversation/PinnedTurnPrompt";
import { createTurnNavigationItems, groupMessagesIntoTurns, userInputHistory } from "./conversation/turns";
import { TurnEditContext } from "./conversation/turn-edit-context";
import { useTurnEditing } from "./conversation/use-turn-editing";
import { isQueueEmpty } from "../session/message-queue";
import { useWorkspaceFileLinks } from "./conversation/use-workspace-file-links";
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
const MESSAGE_SCROLL_CLASS = "message-scroll h-full min-h-0 overflow-auto bg-surface pb-6 [overflow-anchor:none] [scrollbar-gutter:stable_both-edges]";
const MESSAGE_SCROLL_INITIAL_CLASS =
  "message-scroll message-scroll-initial h-full min-h-0 overflow-auto bg-surface pb-6 [overflow-anchor:none] [scrollbar-gutter:stable_both-edges]";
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
// 距顶部小于该距离时预取更早消息，让用户上滑时历史已经接上，而不是撞到顶部再等。
const EARLIER_PRELOAD_THRESHOLD_PX = 240;
const SCROLL_BOTTOM_THRESHOLD_PX = 80;
// 吸顶提问条点回某一轮时，提问卡片顶部留出的距离。
const TURN_JUMP_OFFSET_PX = 8;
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
  const { target, selectedWorkspaceRoot } = useRunTargetContext();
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
  const historyAnchor = useRef<{ sessionId: string | null | undefined; height: number; top: number } | null>(null);
  const projectedSurfaceMessageCount = projectionView?.surfaceMessageCount ?? 0;
  const projectedComposerPhase = projectionView?.composerPhase;
  const effectiveContextSnapshot = contextSnapshot ?? projectionView?.contextSnapshot ?? null;
  const turns = useMemo(() => groupMessagesIntoTurns(messages), [messages]);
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
  const turnNavigationItems = useMemo(
    () => createTurnNavigationItems(turns, isStreaming),
    [isStreaming, turns],
  );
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
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const messageStackRef = useRef<HTMLDivElement | null>(null);
  // 可批注的回复随 messages 变化；经 ref 读取，canAnnotate 保持稳定，选区监听不随每次流式刷新重挂。
  const annotatableIdsRef = useRef<ReadonlySet<string>>(new Set());
  annotatableIdsRef.current = useMemo(() => annotatableMessageIds(messages), [messages]);
  const canAnnotate = useCallback((messageId: string) => !readOnlyReason && annotatableIdsRef.current.has(messageId), [readOnlyReason]);
  const annotations = useResponseAnnotationState({ draftKey, draftRestore, readAnnotationDraft, writeAnnotationDraft, scrollContainerRef, canAnnotate });
  // 评论框保存 / 取消后把焦点还给 Composer：和上层的聚焦请求叠加成同一个递增 id。
  const [annotationFocusRequest, setAnnotationFocusRequest] = useState(0);
  const focusRequestId = composerFocusRequestId + annotationFocusRequest + focusRequest;
  const updateConversationViewportRef = useRef<() => void>(() => {});
  // 是否「贴底自动跟随」：流式输出时保持视图贴底；用户向上滚动阅读历史则暂停，
  // 滚回接近底部时恢复（类似 Cursor 的聊天滚动）。只由用户的滚动意图改写：程序写 scrollTop
  // 之后内容可能又涨了，离底部的距离不能反推出「用户离开了底部」。
  const stickToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const [isAwayFromBottom, setIsAwayFromBottom] = useState(false);
  const turnNavigator = useTurnNavigator(turnNavigationItems);
  const { sync: syncTurnNavigator, scrollToTurn } = turnNavigator;
  const openedSubagentRuns = useRef(new Set<string>());
  const { openTab } = useRightPanel();
  const openContextTab = useCallback(() => openTab({ id: "context", kind: "context", title: "上下文" }), [openTab]);
  const openAttachmentPreview = useCallback((attachment: ComposerAttachment) => {
    if (!attachment.previewUrl) return;
    openTab({
      id: `composer-attachment:${attachment.id}`,
      kind: "image",
      title: attachment.name,
      src: attachment.previewUrl,
    });
  }, [openTab]);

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

  const updateConversationViewport = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const scrollable = el.scrollHeight > el.clientHeight + 1;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = !scrollable || distanceFromBottom < SCROLL_BOTTOM_THRESHOLD_PX;
    // 放不满视口时没有可离开的位置，重新跟随；其余情况不碰贴底状态。
    if (!scrollable) stickToBottomRef.current = true;
    // 贴底跟随中，内容比滚动写入涨得更快只是暂时落后，不算离开底部，按钮不闪。
    setIsAwayFromBottom(scrollable && !atBottom && !stickToBottomRef.current);
    syncTurnNavigator(el, scrollable, atBottom);
  }, [syncTurnNavigator]);

  useLayoutEffect(() => {
    updateConversationViewportRef.current = updateConversationViewport;
  }, [updateConversationViewport]);

  // 用户滚动时统一更新贴底状态、回底按钮和当前轮次。
  const requestEarlier = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el || !browse?.hasEarlier || browse.earlierLoading) return;
    stickToBottomRef.current = false;
    historyAnchor.current = { sessionId, height: el.scrollHeight, top: el.scrollTop };
    void browse.loadEarlier();
  }, [browse, sessionId]);
  const handleMessagesScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (el) {
      const top = el.scrollTop;
      const previousTop = lastScrollTopRef.current;
      lastScrollTopRef.current = top;
      const distanceFromBottom = el.scrollHeight - top - el.clientHeight;
      // 程序写入只会往底部滚（或内容缩短后被夹回底部，距离≈0），向上移动的位置变化一定来自用户
      // （滚轮、触摸、键盘、拖滚动条），向下滚回底部附近则恢复跟随。
      if (top < previousTop - 1 && distanceFromBottom >= 1) stickToBottomRef.current = false;
      else if (top > previousTop && distanceFromBottom < SCROLL_BOTTOM_THRESHOLD_PX) stickToBottomRef.current = true;
    }
    updateConversationViewport();
    if ((scrollContainerRef.current?.scrollTop ?? Infinity) < EARLIER_PRELOAD_THRESHOLD_PX && !browse?.earlierError) requestEarlier();
  }, [updateConversationViewport, requestEarlier, browse?.earlierError]);
  // 已停在顶部时继续向上滚不会产生 scroll 事件，用 wheel 兜底。
  const handleMessagesWheel = useCallback((event: ReactWheelEvent<HTMLElement>) => {
    // 向上滚轮的意图立刻生效：它的 scroll 事件可能晚于同一帧里的跟随写入。
    if (event.deltaY < 0) stickToBottomRef.current = false;
    if (event.deltaY >= 0 || (scrollContainerRef.current?.scrollTop ?? Infinity) > 0 || browse?.earlierError) return;
    requestEarlier();
  }, [requestEarlier, browse?.earlierError]);

  // 流式输出 / 消息增长时，若仍处于贴底状态则跟随滚动到底部。
  const scrollToBottomIfStuck = useCallback(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    // 已经在底部就不写：同一帧里 layout effect 和 ResizeObserver 都会来，每帧只留一次真正的滚动写入。
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 1) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    bottomAnchorRef.current?.scrollIntoView?.({ block: "end" });
    el.scrollTop = el.scrollHeight;
    setIsAwayFromBottom(false);
    updateConversationViewportRef.current();
  }, []);

  const navigateToTurn = useCallback((turnId: string) => {
    const scrolled = scrollToTurn(turnId, () => {
      stickToBottomRef.current = false;
      setIsAwayFromBottom(true);
    });
    if (scrolled) updateConversationViewport();
  }, [scrollToTurn, updateConversationViewport]);

  // 吸顶提问条：平滑滚回这一轮（卡片顶部留 8px），可编辑就直接进入编辑（agent-edit-resend-rewind.md §5.3）。
  const { start: startTurnEdit, editableTurnIds } = turnEditing;
  const jumpToPinnedTurn = useCallback((turnId: string) => {
    const el = scrollContainerRef.current;
    const turnElement = el?.querySelector<HTMLElement>(`[data-conversation-turn-id="${CSS.escape(turnId)}"]`);
    if (!el || !turnElement) return;
    stickToBottomRef.current = false;
    setIsAwayFromBottom(true);
    const top = el.scrollTop + turnElement.getBoundingClientRect().top - el.getBoundingClientRect().top - TURN_JUMP_OFFSET_PX;
    el.scrollTo?.({ top: Math.max(0, top), behavior: "smooth" });
    if (editableTurnIds.has(turnId)) startTurnEdit(turnId);
  }, [editableTurnIds, startTurnEdit]);

  useEffect(() => {
    if (sendScrollRequestId === 0) {
      return;
    }

    // 发送新消息时强制回到底部并恢复自动跟随。
    scrollToBottom();
  }, [scrollToBottom, sendScrollRequestId]);

  // 切换会话时重置为贴底状态，避免上一会话的「已上滚」状态影响新会话。
  useEffect(() => {
    stickToBottomRef.current = true;
    historyAnchor.current = null;
    setIsAwayFromBottom(false);
  }, [sessionId]);

  useLayoutEffect(() => {
    const anchor = historyAnchor.current;
    const el = scrollContainerRef.current;
    if (anchor && anchor.sessionId === sessionId && el && !browse?.earlierLoading) {
      el.scrollTop = anchor.top + el.scrollHeight - anchor.height;
      historyAnchor.current = null;
    } else if (!anchor) scrollToBottomIfStuck();
    updateConversationViewport();
  }, [messages, sessionId, browse?.earlierLoading, scrollToBottomIfStuck, updateConversationViewport]);

  // 已加载的消息填不满视口时没有滚动条，也就不会有上滑动作：继续自动补页直到出现滚动或没有更早消息。
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || el.clientHeight === 0 || browse?.earlierError) return;
    if (el.scrollHeight > el.clientHeight + 1) return;
    // 补页不是用户上滑，保留贴底跟随，避免刚打开会话后流式输出不再自动滚到底。
    const wasStuckToBottom = stickToBottomRef.current;
    requestEarlier();
    stickToBottomRef.current = wasStuckToBottom;
  }, [messages, browse?.hasEarlier, browse?.earlierLoading, browse?.earlierError, requestEarlier]);

  // 同一条 running 消息内部变高时（例如 write_file 持续追加 code preview），
  // messages 引用可能不变；观察消息栈尺寸，保持贴底状态继续跟随尾部。
  // 只在滚动容器 / 消息栈挂载或换掉时重建；最新的回调经 ref 读取，流式每帧更新 messages 不重建观察者。
  const messageScrollMounted = !(messages.length === 0 && (browse?.messageLoading || waitingForInitialList || sessionError));
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const viewport = scrollContainerRef.current;
    const stack = messageStackRef.current;
    if (!viewport) return;

    const observer = new ResizeObserver(() => {
      scrollToBottomIfStuck();
      updateConversationViewportRef.current();
    });
    observer.observe(viewport);
    if (stack) observer.observe(stack);
    return () => observer.disconnect();
  }, [messageScrollMounted, isInitialComposer, scrollToBottomIfStuck]);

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
            className={isInitialComposer ? MESSAGE_SCROLL_INITIAL_CLASS : MESSAGE_SCROLL_CLASS}
            aria-label="会话消息"
          >
              {browse?.messageLoading && <p role="status" className="px-5 py-3 text-act-sm leading-5 text-text-muted">正在加载消息…</p>}
              {sessionError && <p role="alert" className="px-5 py-3 text-act-sm leading-5 text-text-muted">{sessionError}{locatorError ? null : <> <button type="button" onClick={retrySession}>重试</button></>}</p>}
              {browse?.earlierLoading && <p role="status" className="flex items-center justify-center gap-1.5 py-2 text-act-xs leading-4 text-text-faint"><LoaderCircle className="animate-spin" size={12} aria-hidden="true" />正在加载更早消息…</p>}
              {browse?.earlierError && <p role="alert" className="px-5 text-act-xs leading-4 text-text-muted">{browse.earlierError} <button type="button" onClick={requestEarlier}>重试</button></p>}
              {isInitialComposer ? null : sessionId ? (
                <AgentSessionBanner sessionId={sessionId} agentId={ownerAgentId} onOpenRoster={openRoster} className="mb-4" />
              ) : null}
              {isInitialComposer ? null : (
                <TurnEditContext.Provider value={turnEditing.value}>
                <div ref={messageStackRef} className={MESSAGE_STACK_CLASS}>
                  {turns.map((turn, turnIndex) => (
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
                    />
                  ))}
                  {sessionId ? <GrownAgentCard sessionId={sessionId} onOpenRoster={openRoster} /> : null}
                  <div ref={bottomAnchorRef} aria-hidden="true" />
                </div>
                </TurnEditContext.Provider>
              )}
          </section>

          {isInitialComposer || turnEditing.editing ? null : (
            <PinnedTurnPrompt scrollRef={scrollContainerRef} turns={turns} className={MESSAGE_COLUMN_WIDTH_CLASS} onJump={jumpToPinnedTurn} />
          )}
          <TurnNavigator
            items={turnNavigationItems}
            numbered={turnNumbers !== null}
            visible={turnNavigator.railVisible}
            activeTurnId={turnNavigator.activeTurnId}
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
