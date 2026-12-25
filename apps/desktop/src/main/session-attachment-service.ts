import { chmod, constants, copyFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionAttachmentOpenInput, WorkspaceOpenFileResult } from "@actspace/shared";
import { openResolvedFile, type FileApplicationsDeps } from "./file-applications-service";
import { sessionRef } from "./remote-hosts/session-router";
import type { DesktopRpc } from "./service";

const MAX_NAME_BYTES = 200;

/** 附件原文件名 → 可以安全拼在临时目录后面的单个文件名。 */
export function sanitizeAttachmentName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? "")
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (!base) return "attachment";
  if (Buffer.byteLength(base) <= MAX_NAME_BYTES) return base;
  // 超长时保住扩展名，系统靠它找应用。
  const dot = base.lastIndexOf(".");
  const extension = dot > 0 && Buffer.byteLength(base.slice(dot)) <= 32 ? base.slice(dot) : "";
  let stem = "";
  for (const char of base.slice(0, base.length - extension.length)) {
    if (Buffer.byteLength(stem + char + extension) > MAX_NAME_BYTES) break;
    stem += char;
  }
  return stem + extension;
}

export type SessionAttachmentDeps = FileApplicationsDeps & { tempRoot?: string };

/**
 * 用外部应用打开本机会话的附件。制品原件是会话记录的一部分，外部应用一保存就会改坏它，
 * 所以每次都导出一份带原文件名的副本（独立目录，不覆盖用户在旧副本里做过的修改），打开的是副本。
 */
export async function openSessionAttachment(
  input: SessionAttachmentOpenInput,
  rpc: DesktopRpc,
  deps: SessionAttachmentDeps = {},
): Promise<WorkspaceOpenFileResult> {
  const ref = sessionRef(input.sessionId);
  if (ref.hostId) return { ok: false, error: "invalid_target", message: "Remote attachments cannot be opened locally." };
  const target = { sessionId: ref.sessionId, artifactId: input.artifactId };
  let copy: string;
  try {
    const { name } = await rpc.request("artifacts.describe", target);
    const { path } = await rpc.request("artifacts.resolvePath", target);
    const directory = await mkdtemp(join(deps.tempRoot ?? tmpdir(), "actspace-attachment-"));
    copy = join(directory, sanitizeAttachmentName(name));
    await copyFile(path, copy, constants.COPYFILE_EXCL);
    // 可读写、不可执行：`.command` 之类的附件不会因为点一下就被运行。
    await chmod(copy, 0o600);
  } catch {
    return { ok: false, error: "invalid_target", message: "Attachment is unavailable." };
  }
  return openResolvedFile(copy, input, deps);
}
