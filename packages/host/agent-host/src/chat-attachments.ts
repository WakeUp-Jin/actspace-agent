import { extname } from "node:path";
import { formatChatAttachmentIssue } from "@actspace/shared";
import { HostError, type AttachmentRejection } from "@actspace/shared/host-protocol";
import type { UploadReference } from "./uploads.js";

const TEXT_BYTES = 1024 * 1024;
const TOTAL_CHARACTERS = 256_000;
const types = new Map([
  [".txt", "text/plain"], [".md", "text/markdown"], [".markdown", "text/markdown"],
  [".json", "application/json"], [".csv", "text/csv"],
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"],
  [".webp", "image/webp"], [".gif", "image/gif"],
]);

export type ChatFile = { readonly mediaType: string; readonly text?: string };

/** Chat has no workspace reader. Prepare only verified uploads, before any file is pinned. */
export async function prepareChatFiles(
  files: readonly UploadReference[],
  read: (file: UploadReference) => Promise<{ bytes: Buffer; mediaType: string }>,
): Promise<ChatFile[]> {
  const result: ChatFile[] = [];
  for (const [index, file] of files.entries()) {
    const reject = (code: Exclude<AttachmentRejection["code"], "total_text_too_large">) =>
      new HostError(code === "text_too_large" ? "LIMIT_EXCEEDED" : "FORBIDDEN",
        formatChatAttachmentIssue({ code, fileName: file.name }), false, { code, index });
    const mediaType = types.get(extname(file.name).toLowerCase());
    if (!mediaType) throw reject("unsupported_format");
    const image = mediaType.startsWith("image/");
    if (!image && file.size > TEXT_BYTES) throw reject("text_too_large");
    const stored = await read(file);
    if (image) {
      if (stored.mediaType !== mediaType) throw reject("unsupported_format");
      result.push({ mediaType });
      continue;
    }
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(stored.bytes); }
    catch { throw reject("invalid_utf8"); }
    if (text.includes("\0")) throw reject("binary_content");
    result.push({ mediaType, text });
  }
  const counts = result.map(file => file.text?.length ?? 0);
  if (counts.reduce((sum, n) => sum + n, 0) > TOTAL_CHARACTERS) {
    const code = "total_text_too_large";
    throw new HostError("LIMIT_EXCEEDED", formatChatAttachmentIssue({ code, limit: TOTAL_CHARACTERS }), false, { code, counts });
  }
  return result;
}
