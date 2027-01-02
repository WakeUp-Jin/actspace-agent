import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { COMPOSER_REFERENCE_LIMITS, responseAnnotationKey, type ComposerAttachment, type MessageBlock } from "@actspace/shared";
import { sessionsApi } from "../../../api/sessions";
import { returnMessageToInput } from "../../../session/return-to-input";
import { isLocalSession } from "../../../target/locate-session";
import { userMessageIdAt } from "../../../session/transcript";
import { notifySpace } from "../toast/space-toast";
import { taskPromptDraft } from "../../conversation/turn-prompt-draft";
import type { SideChatRuntimeValue } from "../../right-panel/side-chat/side-chat-runtime";
import type { TabInfo } from "../model/space-selectors";
import { hasNarrowInput } from "../roster/engine-agent";

type Prompt = Extract<MessageBlock, { kind: "user" }>;

// 旧消息没有任务原文时，投影把每个附件显示为正文末尾的 [文件名]。只去掉与附件列表完全匹配的一组。
function draftText(user: Prompt, text: string) {
  if (text !== user.content || !user.attachments?.length) return text;
  const suffix = user.attachments.map(item => `[${item.name}]`).join("");
  return text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
}

async function restoreAttachment(sessionId: string, attachment: ComposerAttachment): Promise<ComposerAttachment | null> {
  const artifactPath = attachment.artifactId;
  if (!artifactPath) return null;
  if (attachment.kind !== "image") return attachment;
  const result = await sessionsApi.readArtifact({ sessionId, artifactPath }).catch(() => null);
  if (result?.dataUrl) return { ...attachment, previewUrl: result.dataUrl };
  // 不能预览的图片仍保留原引用，和丢失的附件区分开。
  return result?.error === "unsupported_format" || result?.error === "too_large" ? attachment : null;
}

/** 只从本标签的历史提问复制到草稿。切换目标或失去输入权限时作废未完成的读取。 */
export function useRestoreSpacePrompt(
  { localStore, sessionStore, queue: { tasks } }: Pick<SideChatRuntimeValue, "localStore" | "queue"> & { sessionStore: Pick<SideChatRuntimeValue["sessionStore"], "peek"> },
  info: TabInfo | null, archived: boolean, streaming: boolean,
) {
  const sessionId = info?.sessionId && !archived && isLocalSession(info.sessionId) && !hasNarrowInput(info.agentId)
    && !(info.member && streaming) ? info.sessionId : null;
  const pending = useRef<symbol | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  useLayoutEffect(() => {
    setLoadingId(null);
    return () => { pending.current = null; };
  }, [sessionId]);

  const restore = useCallback(async (user: Prompt) => {
    if (!sessionId || pending.current || user.sourceSeq === undefined) return;
    const request = Symbol();
    pending.current = request;
    setLoadingId(user.id);
    try {
      // user/message 的 messageId 就是 taskId。窗口有缺口或快照未到时只用点中的用户块。
      const journal = sessionStore.peek(sessionId)?.window?.events;
      const taskId = journal && user.runId ? userMessageIdAt(journal, user.sourceSeq, user.runId) : undefined;
      const task = taskId ? tasks.snapshot(sessionId)?.tasks.findLast(item => item.taskId === taskId && item.runId === user.runId) : undefined;
      const draft = taskPromptDraft(sessionId, user, task);
      const previews = new Map(localStore.get(sessionId).attachments?.filter(item => item.artifactId && item.previewUrl?.startsWith("data:"))
        .map(item => [item.artifactId, item.previewUrl]));
      const restored = await Promise.all(draft.attachments.map(item => {
        const previewUrl = previews.get(item.artifactId);
        return previewUrl ? { ...item, previewUrl } : restoreAttachment(sessionId, item);
      }));
      if (pending.current !== request) return;
      const attachments = restored.filter(item => item !== null);
      // 放回时历史项排在前面。先排除与最新草稿冲突的批注，避免旧评论覆盖用户改写或清空的内容。
      const current = localStore.get(sessionId).annotationDraft ?? [];
      const ids = new Set(current.map(item => item.annotationId));
      const ranges = new Set(current.map(responseAnnotationKey));
      const responseAnnotations = draft.responseAnnotations.filter(item => {
        const range = responseAnnotationKey(item);
        if (ids.has(item.annotationId) || ranges.has(range)) return false;
        ids.add(item.annotationId);
        ranges.add(range);
        return true;
      });
      const limit = COMPOSER_REFERENCE_LIMITS.maxResponseAnnotations;
      if (current.length + responseAnnotations.length > limit) {
        notifySpace(`一次最多发送 ${limit} 条批注。请先处理当前草稿，再放回这条提问。`);
        return;
      }
      returnMessageToInput(localStore, sessionId, {
        text: draftText(user, draft.text),
        options: { attachments, responseAnnotations, fileReferences: [...draft.fileReferences] },
      }, attachments.length < restored.length ? { error: "部分附件无法读取，请重新添加。" } : {});
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setLoadingId(null);
      }
    }
  }, [localStore, sessionId, sessionStore, tasks]);
  return useMemo(() => sessionId ? { restore, loadingId } : undefined, [sessionId, restore, loadingId]);
}
