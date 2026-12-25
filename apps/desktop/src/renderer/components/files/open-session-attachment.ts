import { sessionsApi } from "../../api/sessions";
import { externalFailure, OPEN_ERROR_TEXT, type OpenWorkspacePathResult } from "./open-workspace-path";

export type SessionAttachmentTarget = { sessionId: string; artifactId: string; name: string };

/** `openSessionAttachment` 的函数形状；组件里经 `useOpenSessionAttachment()` 拿到的是会弹兜底对话框的版本。 */
export type OpenSessionAttachment = (target: SessionAttachmentTarget) => Promise<OpenWorkspacePathResult>;

/** 本机会话的附件交给系统默认应用（main 打开的是临时副本）。 */
export async function openSessionAttachment({ sessionId, artifactId, name }: SessionAttachmentTarget): Promise<OpenWorkspacePathResult> {
  try {
    return externalFailure(await sessionsApi.openAttachment({ sessionId, artifactId, action: "open" }), name);
  } catch {
    return { ok: false, reason: "error", message: OPEN_ERROR_TEXT };
  }
}
