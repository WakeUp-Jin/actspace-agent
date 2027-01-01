import { attachmentEntry, useDocumentParsingAvailable } from "./composer/attachment-entry";
import { lazy, memo, Suspense, useEffect, useRef } from "react";
import { ErrorBoundary, RenderFailure } from "./ui/ErrorBoundary";
import { useComputerUse } from "./composer/use-computer-use";
import type { ComposerMode, ResponseAnnotationReference } from "@actspace/shared";
import { ContextPopup } from "./ContextPopup";
import { ComposerPalette } from "./composer/ComposerPalette";
import { MessageQueueTray } from "./composer/MessageQueueTray";
import { RunTargetRow } from "./composer/RunTargetRow";
import { useComposerOverlay } from "./composer/use-composer-overlay";
import { useComposerDraft } from "./composer/use-composer-draft";
import { ComposerStatusRow } from "./composer/ComposerStatusRow";
import { ComposerAttachments, useComposerAttachments } from "./composer/ComposerAttachments";
import { ComposerInput, composerPlaceholder, useComposerLayout, type ComposerLayout } from "./composer/ComposerInput";
import { useComposerKeyboard } from "./composer/use-composer-keyboard";
import { SlashMenu, runSlashFunction, useSlashMenu, type ComposerSlashResult } from "./composer/SlashMenu";
import { parseSideChatCommand } from "./composer-slash-commands";
import { useComposerSkills } from "./composer/use-composer-skills";
import { ComposerToolbar } from "./composer/ComposerToolbar";
import { ReviewStrip } from "./composer/ReviewStrip";
import { useComposerModel } from "./composer/use-composer-model";
import { composerSendOptions, useComposerSend } from "./composer/use-composer-send";
import { ComposerNotices, ComposerSendErrorAlert } from "./composer/ComposerNotices";
import type { ComposerProps, ComposerSendOptions, ComposerSurface } from "./composer/composer-types";
import { composerGitFacts, composerLocalRunTarget, useComposerContextSnapshot } from "./composer/composer-run-context";
import { useRunTargetContext } from "../target/run-target-context";
import { describeReadiness, hostReachable } from "../target/readiness";
import { revokeAttachmentPreviews } from "./composer/attachment-preview";

export type {
  ComposerAttachmentDraftReader,
  ComposerAttachmentDraftWriter,
  ComposerDraftReader,
  ComposerDraftRestore,
  ComposerDraftWriter,
  ComposerExecutionContext,
  ComposerProps,
  ComposerReviewSummary,
  ComposerSendOptions,
  ComposerSurface,
  ComposerWorkspaceOption,
} from "./composer/composer-types";

const ComputerUseControls = lazy(() => import("./composer/ComputerUseControls"));

const COMPOSER_WRAP_CLASS =
  "composer-wrap relative mx-auto grid w-[min(calc(100%_-_var(--conversation-inline-padding)_*_2),var(--conversation-content-width))] gap-2 max-[600px]:w-[calc(100%_-_36px)]";
const COMPOSER_INITIAL_WRAP_CLASS =
  "composer-wrap composer-wrap-initial relative mx-auto grid w-[min(calc(100%_-_var(--conversation-inline-padding)_*_2),706px)] gap-2 max-[600px]:w-[calc(100%_-_36px)]";
// 低对比细边加柔和阴影，聚焦时两者都加深（09，06 §5.1）。单行时胶囊形，多行时 18px 圆角。
const COMPOSER_PANEL_BASE_CLASS =
  "composer-panel relative grid overflow-visible border shadow-act-composer transition-[box-shadow,border-color,background-color] duration-(--motion-fast) focus-within:shadow-act-composer-focus";
const COMPOSER_PANEL_SHAPE_CLASS: Record<"inline" | "stacked", string> = {
  inline: "rounded-act-pill",
  stacked: "rounded-act-xl",
};
const COMPOSER_PANEL_IDLE_CLASS = "border-composer bg-surface focus-within:border-composer-focus";
const EMPTY_RESPONSE_ANNOTATIONS: readonly ResponseAnnotationReference[] = [];
const COMPOSER_PANEL_DROP_ACTIVE_CLASS = "border-line-strong bg-selected";

function getComposerWrapClass(surface: ComposerSurface) {
  return surface === "initial" ? COMPOSER_INITIAL_WRAP_CLASS : COMPOSER_WRAP_CLASS;
}

function getComposerPanelClass(surface: ComposerSurface, layout: ComposerLayout, dragActive: boolean) {
  return [
    COMPOSER_PANEL_BASE_CLASS,
    surface === "initial" ? "composer-panel-initial" : "",
    COMPOSER_PANEL_SHAPE_CLASS[layout],
    dragActive ? COMPOSER_PANEL_DROP_ACTIVE_CLASS : COMPOSER_PANEL_IDLE_CLASS,
  ].filter(Boolean).join(" ");
}

export const Composer = memo(function Composer({
  surface = "followup", sessionId, contextSnapshot, contextState, statusNotice = null, permissionControl, placeholder, readOnlyReason, statusRow,
  isStreaming = false, isAborting = false, isCompacting = false, messageQueue, onSend, onAbort, onOpenSideChat, prepareComputerUse,
  models, engine = false, defaultModelId, modelPicks, setModelPicks, selectedModelId: controlledSelectedModelId, onSelectedModelChange,
  mode = "agent", onModeChange, selectedSkills = [], onSelectedSkillsChange,
  workspaceOptions = [], selectedWorkspaceRoot, onSelectWorkspace, executionContext,
  draftKey, readDraft, writeDraft, readAttachmentDraft, writeAttachmentDraft, draftRestore, inputHistory = [], focusRequestId = 0, initialLeading,
  onOpenAttachmentPreview, onExpandContext, reviewSummary, onOpenReview,
  responseAnnotations = EMPTY_RESPONSE_ANNOTATIONS, onResponseAnnotationsChange, responseAnnotationNotice,
}: ComposerProps) {
  const isChatForm = mode === "chat";
  const openSideChat = isChatForm ? undefined : onOpenSideChat;
  const { target, capabilities, readiness, choices } = useRunTargetContext();
  const isRemoteTarget = target.kind === "remote";
  const documentParsing = useDocumentParsingAvailable();
  const remoteHost = target.kind === "remote" ? choices?.hosts.find((host) => host.hostId === target.hostId) : undefined;
  const effectiveContextSnapshot = useComposerContextSnapshot(sessionId, contextState, contextSnapshot);
  const overlays = useComposerOverlay();
  // 有队列时运行中也能输入；没有队列的调用方保持运行中锁定输入框。
  const readOnly = readOnlyReason !== undefined;
  const computer = useComputerUse(Boolean(prepareComputerUse) && target.kind === "local" && !engine && !readOnly, sessionId, isStreaming && mode === "agent");
  const inputLocked = (isStreaming && !messageQueue) || readOnly;
  const attachmentState = useComposerAttachments({
    draftKey,
    readAttachmentDraft,
    writeAttachmentDraft,
    isChatForm,
    isRemoteTarget,
    inputLocked,
    onBeforePick: () => overlays.setOpen({ kind: "palette" }, false),
    onRemoved: (attachmentId) => sender.clearAttachmentIssue(attachmentId),
  });
  const { attachments, setAttachments, setError: setAttachmentError } = attachmentState;
  const composerRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const draft = useComposerDraft({
    draftKey,
    readDraft,
    writeDraft,
    draftRestore,
    focusRequestId,
    inputRef,
    onSwitched: () => {
      sender.setError(null);
      keyboard.resetHistory();
      slash.reset();
      layout.resetStuck();
    },
    onRestored: (restore) => {
      keyboard.resetHistory();
      setAttachments((current) => {
        const restored = restore.attachments ?? [];
        revokeAttachmentPreviews(current, restored);
        return restored;
      });
      setAttachmentError(null);
      sender.setError(restore.error ? { message: restore.error, issue: restore.attachmentIssue } : null);
      slash.reset();
    },
  });
  const { message, setMessage, setText: setDraftText } = draft;
  const hasAttachments = attachments.length > 0 || (!isChatForm && selectedSkills.length > 0);
  // 能否发送看 readiness（15 T7）：远端看 Host，本机看有没有工作区。不能时的原因进发送按钮 tooltip 和状态行。
  const remoteReady = readiness.state === "ready";
  const targetNotReady = readiness.state !== "ready" ? describeReadiness(readiness, isRemoteTarget ? target.hostName : "") : null;
  const reachable = hostReachable(readiness);
  const model = useComposerModel({
    target,
    sessionId: sessionId ?? null,
    models,
    defaultModelId,
    modelPicks,
    setModelPicks,
    selectedModelId: controlledSelectedModelId,
    onSelectedModelChange,
    remoteReady,
    selectedSkills,
    configure: !readOnly,
    engine,
  });
  const hasContent = Boolean(message.trim()) || attachments.length > 0 || responseAnnotations.length > 0;
  const sender = useComposerSend({
    sessionId,
    draftKey,
    writeDraft,
    // `/side 问题` 不发到当前会话：开一个侧边对话，问题发到那边。失败时和普通发送一样放回草稿。
    onSend: onSend && ((text, options) => {
      const question = openSideChat ? parseSideChatCommand(text) : null;
      return question === null ? onSend(text, options) : openSideChat!(question, options);
    }),
    remote: isRemoteTarget,
    ready: hasContent && model.available && readiness.state === "ready",
    text: message,
    attachments,
    clearDraft: () => {
      setDraftText("");
      keyboard.resetHistory();
      setAttachments([]);
      if (responseAnnotations.length > 0) onResponseAnnotationsChange?.([]);
      setAttachmentError(null);
      closeFloatingPanels();
    },
    restoreDraft: (text, sentAttachments) => {
      setMessage(current => current || text);
      setAttachments(current => current.length ? current : sentAttachments);
    },
  });
  const skills = useComposerSkills({ workspaceRoot: selectedWorkspaceRoot, selected: selectedSkills, onSelectedChange: onSelectedSkillsChange });
  const slash = useSlashMenu({
    message,
    inputLocked,
    isChatForm,
    isStreaming,
    allowSideChat: Boolean(openSideChat) && !engine,
    engine,
    skills: skills.items,
    composerRef,
    inputRef,
    setDraftText,
    onDraftReplaced: () => keyboard.resetHistory(),
  });
  const keyboard = useComposerKeyboard({
    inputRef,
    message,
    setDraftText,
    inputHistory,
    modeShortcut: !isChatForm,
    onModeShortcut: () => selectMode("plan"),
    slash: {
      open: slash.open,
      resultCount: slash.results.length,
      active: slash.active,
      dismiss: slash.dismiss,
      move: slash.move,
      select: selectSlashResult,
    },
    onSend: sendCurrentMessage,
    onCtrlEnter: isStreaming && hasContent && messageQueue ? steerCurrentMessage : undefined,
    onEmptyEnter: messageQueue?.steerOnEmptyEnter && !hasContent ? steerFirstQueued : undefined,
  });
  const layout = useComposerLayout({
    surface,
    mode,
    message,
    inputRef,
    hasExtras: hasAttachments || responseAnnotations.length > 0,
    remeasureKey: model.selectedModelId,
  });
  const { branchLabel, runLocation } = composerGitFacts(executionContext);

  // Composer 只挂一次（16 T14），换会话不重挂：开着的菜单和上下文用量浮层收起，不带到下一个会话。
  useEffect(() => {
    overlays.close();
    slash.dismiss();
    slash.reset();
  }, [draftKey, readOnly, overlays.close, slash.dismiss, slash.reset]);

  useEffect(() => {
    if (!slash.open) return;
    overlays.close();
    void skills.load();
  }, [selectedWorkspaceRoot, slash.open, overlays.close, skills.load]);

  useEffect(() => {
    if (overlays.overlay === null) return;
    slash.dismiss();
  }, [overlays.overlay, slash.dismiss]);

  // 打开 `+` 面板就加载 Skills：主页的搜索也要能搜到它们。
  useEffect(() => {
    if (!overlays.paletteOpen || isChatForm) return;
    void skills.load();
  }, [overlays.paletteOpen, isChatForm, selectedWorkspaceRoot, skills.load]);

  function closeFloatingPanels() {
    overlays.close();
    slash.dismiss();
  }

  function selectMode(nextMode: ComposerMode) {
    overlays.setOpen({ kind: "palette" }, false);
    if (readOnly) return;
    void Promise.resolve(onModeChange?.(nextMode)).catch((error: unknown) => {
      sender.setError({ message: error instanceof Error ? error.message : String(error) });
    });
  }

  function createSendOptions(includeAttachments: boolean): ComposerSendOptions {
    return composerSendOptions({
      model: engine ? undefined : model.selectedModelId,
      mode,
      selectedSkills,
      runtimeOptions: model.runtimeOptions,
      ...(includeAttachments ? { attachments, responseAnnotations } : {}),
    });
  }

  function selectSlashResult(result: ComposerSlashResult | undefined) {
    if (!result) return;
    if (result.kind === "function" && result.item.id === "side") {
      setDraftText("/side ");
      keyboard.resetHistory();
      inputRef.current?.focus();
      return;
    }
    if (result.kind === "skill") skills.toggle(result.item.id ?? result.item.name);
    // /compact 在运行中锁定输入或模型不可用时不执行，菜单保持打开。
    else if (!runSlashFunction(result.item.id, {
      selectMode,
      compact: onSend && !inputLocked && model.available ? () => onSend("/compact", createSendOptions(false)) : undefined,
      openContext: engine ? undefined : onExpandContext,
      openReview: onOpenReview,
    })) return;
    slash.finish();
  }

  function sendCurrentMessage() {
    if (inputLocked) return;
    sender.send(createSendOptions(true));
  }

  function steerCurrentMessage() {
    if (!messageQueue || inputLocked || !sender.canSend || overlays.overlay !== null) return;
    if (message.trim() === "/compact" || (openSideChat && parseSideChatCommand(message.trim()) !== null)) {
      sendCurrentMessage();
      return;
    }
    const runId = messageQueue.currentRunId?.();
    const blocked = isAborting ? "正在停止，不能引导。" : isCompacting ? "压缩中不能引导，请稍后再试。"
      : messageQueue.queue.paused ? "队列已暂停，不能引导。" : messageQueue.steerBlockedReason;
    if (blocked || !runId) {
      sender.setError({ message: blocked ?? "当前运行暂时不能引导，请稍后再试。" });
      return;
    }
    sender.send({ ...createSendOptions(true), steerRunId: runId });
  }

  function steerFirstQueued() {
    if (!messageQueue || inputLocked || isAborting || !reachable || overlays.overlay !== null) return;
    const { queue, running, steerBlockedReason } = messageQueue;
    const first = queue.items[0];
    if (running && !queue.paused && steerBlockedReason === null && first?.kind === "message") messageQueue.onSteer(first.id);
  }

  function requestComputerUse() {
    const capabilities = models?.find(item => item.key === model.selectedModelId)?.capabilities;
    if (readiness.state !== "ready") sender.setError({ message: "请先选择本机工作区。" });
    else if (!model.available || (capabilities && (!capabilities.input.includes("image") || capabilities.toolUse === "unsupported"))) {
      sender.setError({ message: "操控电脑需要支持图片和工具的模型，请切换模型。" });
    } else {
      sender.setError(null);
      overlays.setOpen({ kind: "computer-use" }, true);
      return;
    }
    inputRef.current?.focus();
  }

  function renderComposerInput() {
    return (
      <ComposerInput
        inputRef={inputRef}
        surface={surface}
        placeholder={readOnlyReason ?? placeholder ?? composerPlaceholder(mode, surface, isStreaming && Boolean(messageQueue))}
        value={message}
        disabled={inputLocked}
        slash={{ open: slash.open, menuId: slash.menuId, activeOptionId: slash.activeOptionId }}
        onChange={(text) => {
          setDraftText(text);
          keyboard.resetHistory();
          slash.reset();
        }}
        onPaste={(event) => {
          void attachmentState.pasteImages(event);
        }}
        onKeyDown={keyboard.onKeyDown}
      />
    );
  }

  function renderAttachmentStrip() {
    if (!hasAttachments) return null;
    return (
      <ComposerAttachments
        attachments={attachments}
        selectedSkills={selectedSkills}
        issueAttachmentId={sender.error?.issue?.attachmentId}
        onPreview={onOpenAttachmentPreview}
        onRemove={attachmentState.remove}
        onRemoveSkill={skills.toggle}
      />
    );
  }

  function exitMode() {
    selectMode("agent");
    overlays.close();
    // chip 随之卸载，焦点交还输入框，不落到 body 上。
    inputRef.current?.focus();
  }

  function renderToolbar() {
    return (
      <ComposerToolbar
        mode={mode}
        isStreaming={isStreaming}
        paletteOpen={overlays.paletteOpen}
        onTogglePalette={() => overlays.toggle({ kind: "palette" })}
        onExitMode={exitMode}
        hideModel={engine}
        model={{
          catalog: model.catalog,
          selectedModelId: model.catalogSelectedModelId,
          onSelect: (modelId) => {
            model.selectModel(modelId);
            overlays.setOpen({ kind: "model" }, false);
          },
          options: model.pickerOptions,
          open: overlays.modelOpen,
          onOpenChange: (open) => overlays.setOpen({ kind: "model" }, open),
          triggerLabel: model.displayLabel,
          triggerTitle: model.title,
          disabled: isRemoteTarget && remoteHost?.state !== "connected",
        }}
        send={{
          isStreaming,
          isAborting,
          isCompacting,
          queueEnabled: Boolean(messageQueue),
          pausedWithItems: Boolean(messageQueue?.queue.paused && messageQueue.queue.items.length),
          canSend: sender.canSend,
          modelAvailable: model.available,
          notReady: targetNotReady,
          hostReachable: reachable,
        }}
        onSend={sendCurrentMessage}
        onAbort={onAbort}
      />
    );
  }

  function renderPanel() {
    const entry = attachmentEntry({ isChatForm, acceptsFiles: capabilities.attachments.files, isRemoteTarget, documentParsing });
    return (
      <ComposerPalette
        open={!readOnly && overlays.paletteOpen}
        onOpenChange={(open) => overlays.setOpen({ kind: "palette" }, open)}
        onReturnFocus={() => inputRef.current?.focus()}
        onComputerUse={computer.canSelect && mode === "agent" && !isStreaming ? requestComputerUse : undefined}
        mode={mode}
        sessionStarted={surface !== "initial"}
        modeDisabled={isStreaming}
        onSelectMode={selectMode}
        engine={engine}
        attachment={{
          label: entry.label,
          description: entry.description,
          icon: entry.icon,
          onSelect: () => void (entry.picker === "images" ? attachmentState.selectImages() : attachmentState.selectFiles(entry.picker)),
        }}
        skills={isChatForm ? null : {
          items: skills.items,
          loading: skills.loading,
          error: skills.error,
          selected: selectedSkills,
          onToggle: skills.toggle,
          onRetry: () => void skills.load(true),
        }}
      >
        <div
          className={getComposerPanelClass(surface, layout.layout, attachmentState.dragActive)}
          aria-label="消息输入面板"
          {...attachmentState.dropTarget}
        >
          <ComposerNotices
            annotations={onResponseAnnotationsChange ? { items: responseAnnotations, notice: responseAnnotationNotice, onClear: () => onResponseAnnotationsChange([]) } : undefined}
            statusNotice={statusNotice}
            sending={sender.sending}
            uploadProgress={sender.uploadProgress}
            attachmentError={attachmentState.error}
          >
            {!readOnly && renderAttachmentStrip()}
          </ComposerNotices>
          <div
            ref={layout.bodyRef}
            className={layout.bodyClass}
            data-layout={layout.layout}
          >
            {renderComposerInput()}
            {!readOnly && renderToolbar()}
          </div>
          <SlashMenu
            surface={surface}
            slash={slash}
            mode={mode}
            selectedSkills={selectedSkills}
            skillsLoading={skills.loading}
            skillsError={skills.error}
            skillCount={skills.items.length}
            onSelect={selectSlashResult}
            onRetrySkills={() => void skills.load(true)}
          />
        </div>
      </ComposerPalette>
    );
  }

  function renderReviewActionsStrip() {
    if (!capabilities.review.enabled || isChatForm || !reviewSummary || reviewSummary.status === "empty") return null;
    return <ReviewStrip summary={reviewSummary} onOpenReview={onOpenReview} />;
  }

  function renderComposerStatusRow() {
    if (surface !== "followup") return null;
    if (statusRow !== undefined) return statusRow;
    return (
      <ComposerStatusRow
        form={isChatForm ? "chat" : "agent"}
        target={target}
        notReady={targetNotReady}
        host={remoteHost}
        remoteDescription={choices?.description}
        branchLabel={branchLabel}
        runLocation={runLocation}
        permissionControl={readOnly ? undefined : permissionControl}
        engine={engine}
        context={{
          snapshot: effectiveContextSnapshot,
          open: overlays.contextOpen,
          onToggle: () => overlays.toggle({ kind: "context" }),
        }}
        stats={{
          openStat: overlays.openStat,
          onOpenChange: (stat, open) => overlays.setOpen({ kind: "stats", stat }, open),
        }}
      />
    );
  }

  function renderInitialContextRow() {
    // 只在新建页；对话中运行目标已锁定，由状态行只读显示。
    if (surface !== "initial") return null;
    // Chat 不用工作区和分支：本机 Chat 整行不显示，远端 Chat 只留运行位置。
    if (isChatForm && !isRemoteTarget && !initialLeading) return null;
    const hideTarget = isChatForm && !isRemoteTarget;
    return (
      <RunTargetRow
        openField={overlays.runTargetField}
        onOpenChange={(field, open) => overlays.setOpen({ kind: "run-target", field }, open)}
        target={target}
        notReady={targetNotReady}
        locationOnly={isChatForm}
        leading={initialLeading}
        hideTarget={hideTarget}
        remoteDescription={choices?.description}
        onSelectRemoteWorkspace={(workspaceId) => choices?.selectWorkspace(workspaceId)}
        local={composerLocalRunTarget({ workspaceOptions, selectedWorkspaceRoot, onSelectWorkspace, executionContext, newWorktree: capabilities.newWorktree })}
      />
    );
  }

  return (
    <footer className={getComposerWrapClass(surface)} ref={composerRef}>
      {overlays.contextOpen ? (
        <ContextPopup
          anchorRef={composerRef}
          snapshot={effectiveContextSnapshot}
          contextState={contextState}
          onClose={() => overlays.setOpen({ kind: "context" }, false)}
          onExpand={
            onExpandContext
              ? () => {
                  onExpandContext();
                  overlays.setOpen({ kind: "context" }, false);
                }
              : undefined
          }
        />
      ) : null}
      {!readOnly && renderReviewActionsStrip()}
      {!readOnly && renderInitialContextRow()}
      {prepareComputerUse && (computer.view || overlays.overlay?.kind === "computer-use") ? (
        <ErrorBoundary area="操控电脑" resetKey={sessionId} fallback={({ error, retry }) => <RenderFailure message="无法显示操控状态，可按 ⌃⌥Esc 紧急停止。" error={error} onRetry={retry} />}>
          <Suspense fallback={null}>
            <ComputerUseControls
              control={computer}
              open={overlays.overlay?.kind === "computer-use"}
              close={() => overlays.setOpen({ kind: "computer-use" }, false)}
              prepare={() => prepareComputerUse(createSendOptions(false))}
              returnFocus={inputRef}
              streaming={isStreaming || sender.sending}
            />
          </Suspense>
        </ErrorBoundary>
      ) : null}
      {sender.error || computer.pluginError ? <ComposerSendErrorAlert message={sender.error?.message ?? "读取插件状态失败，请重新打开应用。"} /> : null}
      {/* 队列托盘在输入框外面、紧贴在它上方（09）：不随输入框的圆角和单行 / 多行变化。 */}
      {!readOnly && messageQueue ? (
        <MessageQueueTray
          controls={messageQueue}
          blockedReason={reachable ? undefined : targetNotReady?.reason}
          inputEmpty={!hasContent}
        />
      ) : null}
      {renderPanel()}
      {renderComposerStatusRow()}
    </footer>
  );
});
