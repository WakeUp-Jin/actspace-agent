import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { MessageBlock } from "@actspace/shared";
import { useSessionLocalState, type SessionLocalStore } from "../../../session/session-local-store";
import { isLocalSession } from "../../../target/locate-session";
import { useRunTargetContext } from "../../../target/run-target-context";
import { useSessionDrafts } from "../../composer/composer-context";
import type { ComposerProps } from "../../composer/composer-types";
import { ResponseAnnotationCommentPopover } from "../../messages/ResponseAnnotationCommentPopover";
import { ResponseAnnotationHighlights } from "../../messages/ResponseAnnotationHighlights";
import { ResponseSelectionMenu } from "../../messages/ResponseSelectionMenu";
import { ResponseAnnotationContext } from "../../messages/response-annotation-context";
import { useResponseAnnotationState } from "../../messages/useResponseAnnotationState";

type ReplyComposer = Pick<ComposerProps, "responseAnnotations" | "onResponseAnnotationsChange" | "responseAnnotationNotice" | "focusRequestId">;
const EMPTY_COMPOSER: ReplyComposer = {};
const ReplyComposerContext = createContext<ReplyComposer>(EMPTY_COMPOSER);
export const useSpaceReplyComposer = () => useContext(ReplyComposerContext);

/** 汇报工具和纯文本通道没有可提交的助手引用。只追加用户选中的字，保留本会话最新的附件和批注。 */
function appendQuote(store: SessionLocalStore, sessionId: string, selected: string) {
  store.update(sessionId, state => {
    const current = state.composerText ?? "";
    const quoted = selected.replace(/^/gm, "> ");
    const text = `${current}${current ? "\n\n" : ""}${quoted}\n\n`;
    return {
      ...state,
      composerText: text,
      draft: { ...state.draft, id: Date.now(), sessionId, text, attachments: state.attachments, responseAnnotations: state.annotationDraft },
    };
  });
}

export function SpaceReplyAnnotations({ children, sessionId, localStore, messages, scrollContainerRef, readOnly, inputLocked, textOnly }: {
  children: ReactNode;
  sessionId: string;
  localStore: SessionLocalStore;
  messages: readonly MessageBlock[];
  scrollContainerRef: RefObject<HTMLElement | null>;
  readOnly: boolean;
  inputLocked: boolean;
  textOnly: boolean;
}) {
  // SpaceDock 对本机会话使用本机目标，服务器成员才沿用主栏的就绪状态。
  const { readiness } = useRunTargetContext();
  const selectable = !readOnly && !inputLocked && (isLocalSession(sessionId) || readiness.state === "ready");
  // 只在用户做选择时查原始块。SpaceStream 会把 report_to_user 画成普通回复，不能把工具的事件号发给 Host 当作助手事件号。
  const latest = useRef(messages);
  latest.current = messages;
  const source = useCallback((id: string) => {
    const block = latest.current.find(item => item.id === id);
    if (block?.kind === "tool" && block.space?.tool === "report_to_user") return "text";
    if (block?.kind !== "assistant" || block.sourceSeq === undefined) return null;
    return !textOnly && id === `v2-${block.sourceSeq}` ? "annotation" : "text";
  }, [textOnly]);
  const canAnnotate = useCallback((id: string) => !readOnly && source(id) === "annotation", [readOnly, source]);
  const textQuote = useMemo(() => ({
    canQuote: (id: string) => source(id) === "text",
    append: (text: string) => appendQuote(localStore, sessionId, text),
  }), [localStore, sessionId, source]);
  const { draftKey, readAnnotationDraft, writeAnnotationDraft } = useSessionDrafts(localStore, sessionId);
  const draftRestore = useSessionLocalState(localStore, sessionId, state => state.draft);
  const { contextValue, drafts, setDrafts, notice } = useResponseAnnotationState({
    draftKey, draftRestore, readAnnotationDraft, writeAnnotationDraft, scrollContainerRef, canAnnotate,
  });
  const [focusRequestId, setFocusRequestId] = useState(0);
  const composer = useMemo<ReplyComposer>(() => ({
    responseAnnotations: drafts, onResponseAnnotationsChange: setDrafts, responseAnnotationNotice: notice, focusRequestId,
  }), [drafts, setDrafts, notice, focusRequestId]);

  return (
    <ResponseAnnotationContext.Provider value={readOnly || textOnly ? null : contextValue}>
      <ReplyComposerContext.Provider value={readOnly || textOnly ? EMPTY_COMPOSER : composer}>
        {selectable ? <ResponseSelectionMenu scrollContainerRef={scrollContainerRef} canAnnotate={canAnnotate} onAddAnnotation={contextValue.addDraft} textQuote={textQuote} /> : null}
        {children}
        {!readOnly && !textOnly ? (
          <>
            <ResponseAnnotationCommentPopover scrollContainerRef={scrollContainerRef} onClose={() => setFocusRequestId(id => id + 1)} />
            <ResponseAnnotationHighlights messages={messages} scrollContainerRef={scrollContainerRef} />
          </>
        ) : null}
      </ReplyComposerContext.Provider>
    </ResponseAnnotationContext.Provider>
  );
}
