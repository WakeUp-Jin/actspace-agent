import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { responseAnnotationKey, type ComposerAttachment, type MessageBlock } from "@actspace/shared";
import { sessionsApi } from "../../../api/sessions";
import { returnMessageToInput } from "../../../session/return-to-input";
import { isLocalSession } from "../../../target/locate-session";
import { turnPromptDraft } from "../../conversation/turn-prompt-draft";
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
  { localStore, queue: { tasks } }: Pick<SideChatRuntimeValue, "localStore" | "queue">,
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
      const draft = turnPromptDraft(sessionId, user, tasks.snapshot(sessionId));
      const restored = await Promise.all(draft.attachments.map(item => restoreAttachment(sessionId, item)));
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
  }, [localStore, sessionId, tasks]);
  return useMemo(() => sessionId ? { restore, loadingId } : undefined, [sessionId, restore, loadingId]);
}
