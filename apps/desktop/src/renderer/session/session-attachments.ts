import type { ComposerAttachment, MessageBlock } from "@actspace/shared";
import { isLocalSession } from "../target/locate-session";

/**
 * 本机会话里这个附件存成的制品 ID；远端会话、刚发出还没落库的附件（只有本机路径）返回 undefined。
 * 落库的用户消息里 `id` 和 `path` 都是制品 ID，编辑重发的带 `artifactId`。
 */
export function localAttachmentArtifactId(sessionId: string | null | undefined, attachment: ComposerAttachment): string | undefined {
  if (!sessionId || !isLocalSession(sessionId)) return undefined;
  return attachment.artifactId ?? (attachment.path === attachment.id ? attachment.id : undefined);
}

/** 本会话里文件名与 `name` 完全相同的附件，多个时取最近的一个。 */
export function findSessionAttachment(sessionId: string | null | undefined, messages: readonly MessageBlock[], name: string): { artifactId: string; name: string } | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.kind !== "user") continue;
    const attachments = message.attachments ?? [];
    for (let at = attachments.length - 1; at >= 0; at -= 1) {
      if (attachments[at].name !== name) continue;
      const artifactId = localAttachmentArtifactId(sessionId, attachments[at]);
      if (artifactId) return { artifactId, name };
    }
  }
  return undefined;
}
