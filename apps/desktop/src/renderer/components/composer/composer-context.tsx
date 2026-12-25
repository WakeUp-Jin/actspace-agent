import type { ComposerModelControl } from "./use-composer-model";
import { createContext, useCallback, useContext, useMemo } from "react";
import type { ComposerAttachment, ComposerMode, ModelSelectionId, ResponseAnnotationReference, UsableModelView } from "@actspace/shared";
import type { SessionLocalStore } from "../../session/session-local-store";
import type { ComposerAttachmentDraftReader, ComposerAttachmentDraftWriter, ComposerDraftReader, ComposerDraftRestore, ComposerDraftWriter, ComposerProps } from "../Composer";
import type { MessageQueueControls } from "./MessageQueueTray";

export type ComposerDrafts = {
  readonly draftKey: string;
  readonly readDraft: ComposerDraftReader;
  readonly writeDraft: ComposerDraftWriter;
  /** 还没发送的附件也按 draftKey 存，切换会话时换出换入（16 T14）。 */
  readonly readAttachmentDraft: ComposerAttachmentDraftReader;
  readonly writeAttachmentDraft: ComposerAttachmentDraftWriter;
  /** 草稿回复批注按 draftKey 存在上层，切换会话、切到设置页再回来都不丢。 */
  readonly readAnnotationDraft: (draftKey: string) => ResponseAnnotationReference[];
  readonly writeAnnotationDraft: (draftKey: string, annotations: readonly ResponseAnnotationReference[]) => void;
};

/**
 * 输入框（14 S7，02 §3.3）：模式、技能、模型、草稿读写、消息队列和一次性提示。由 App 提供，WorkbenchLayout / ConversationView 读取。
 * 字段名沿用原来的 prop 名。草稿字段缺省时，Composer 和批注状态用组件自己的内存草稿（单独渲染时）。
 */
export type ComposerContextValue = Partial<ComposerDrafts> & ComposerModelControl & {
  readonly prepareComputerUse?: ComposerProps["prepareComputerUse"];
  /** 运行中发送的消息队列；只在后续对话的 Composer 上显示。 */
  readonly messageQueue?: MessageQueueControls;
  /** Composer 上方的一次性提示，例如「对话还很短，暂时不需要压缩」。 */
  readonly composerNotice: string | null;
  readonly defaultModelId?: ModelSelectionId;
  readonly selectedModelId?: ModelSelectionId;
  readonly onSelectedModelChange?: (modelId: ModelSelectionId) => void;
  readonly composerMode?: ComposerMode;
  readonly onComposerModeChange?: (mode: ComposerMode) => void | Promise<void>;
  readonly selectedSkills?: string[];
  readonly onSelectedSkillsChange?: (skills: string[]) => void;
  readonly models?: UsableModelView[];
  readonly draftRestore?: ComposerDraftRestore | null;
};

const sameItems = (left: readonly unknown[], right: readonly unknown[]) => left.length === right.length && left.every((item, index) => item === right[index]);
const EMPTY_ATTACHMENTS: ComposerAttachment[] = [];

export const ComposerContext = createContext<ComposerContextValue | null>(null);

export function useComposerContext(): ComposerContextValue {
  const value = useContext(ComposerContext);
  if (!value) throw new Error("useComposerContext 需要 ComposerContext");
  return value;
}

/**
 * 文字、附件和回复批注草稿按会话存在 SessionLocalStore 里，只存在内存里，归档时随会话一起释放。
 * `draft`（放回输入框的消息）在用户改动之后作废：否则切走再回来会重新恢复一遍，盖掉改动。
 */
export function useSessionDrafts(localStore: SessionLocalStore, sessionId: string | null): ComposerDrafts {
  const draftKey = sessionId ?? "__draft__";
  const readDraft = useCallback<ComposerDraftReader>((key) => localStore.get(key).composerText ?? "", [localStore]);
  const writeDraft = useCallback<ComposerDraftWriter>((key, text) => {
    localStore.update(key, (state) => (state.composerText ?? "") === text ? state
      : { ...state, composerText: text || undefined, ...(state.draft && state.draft.text !== text ? { draft: undefined } : {}) });
  }, [localStore]);
  const readAttachmentDraft = useCallback<ComposerAttachmentDraftReader>((key) => localStore.get(key).attachments ?? EMPTY_ATTACHMENTS, [localStore]);
  const writeAttachmentDraft = useCallback<ComposerAttachmentDraftWriter>((key, attachments) => {
    localStore.update(key, (state) => (state.attachments ?? EMPTY_ATTACHMENTS) === attachments || (attachments.length === 0 && !state.attachments)
      ? state
      : { ...state, attachments: attachments.length ? attachments : undefined, ...(state.draft && (state.draft.attachments ?? EMPTY_ATTACHMENTS) !== attachments ? { draft: undefined } : {}) });
  }, [localStore]);
  const readAnnotationDraft = useCallback((key: string) => localStore.get(key).annotationDraft ?? [], [localStore]);
  const writeAnnotationDraft = useCallback((key: string, annotations: readonly ResponseAnnotationReference[]) => {
    localStore.update(key, (state) => annotations.length === 0 && !state.annotationDraft ? state : { ...state, annotationDraft: annotations.length ? [...annotations] : undefined,
      ...(state.draft && !sameItems(state.draft.responseAnnotations ?? [], annotations) ? { draft: undefined } : {}) });
  }, [localStore]);
  return useMemo(
    () => ({ draftKey, readDraft, writeDraft, readAttachmentDraft, writeAttachmentDraft, readAnnotationDraft, writeAnnotationDraft }),
    [draftKey, readDraft, writeDraft, readAttachmentDraft, writeAttachmentDraft, readAnnotationDraft, writeAnnotationDraft],
  );
}
