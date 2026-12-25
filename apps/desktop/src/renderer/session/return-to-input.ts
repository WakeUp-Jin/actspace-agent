import type { ComposerDraftRestore } from "../components/Composer";
import { cancelledMessageDraft, type QueuedComposerMessage } from "./message-queue";
import type { SessionLocalStore } from "./session-local-store";

/**
 * 把一条没发出去的消息（提交失败、还没开始就停止、从队列里取回编辑）放回这个会话的输入框。
 * 输入框里已经有内容时合并，不覆盖。合并结果同时写进草稿：输入框没挂载（切到别的标签或会话）时回来仍能看到。
 */
export function returnMessageToInput(
  store: SessionLocalStore,
  sessionId: string,
  message: Pick<QueuedComposerMessage, "text" | "options">,
  issues: Pick<ComposerDraftRestore, "error" | "attachmentIssue" | "referenceIssue"> = {},
): void {
  store.update(sessionId, state => {
    const merged = cancelledMessageDraft(message, { text: state.composerText, attachments: state.attachments, annotations: state.annotationDraft });
    return {
      ...state,
      composerText: merged.text || undefined,
      attachments: merged.attachments,
      annotationDraft: merged.responseAnnotations,
      draft: { id: Date.now(), sessionId, ...merged, ...issues },
    };
  });
}
