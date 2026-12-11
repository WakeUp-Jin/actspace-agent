import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function firstLine(text: string): string {
  return (text.split("\n")[0] ?? "").trim();
}

/** 任务内容里能给服务器看的文字（和信箱里 `<agent_message>` 的格式一样，原样给）。 */
export function contentText(content: RuntimeJsonValue): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = content.flatMap((part) => {
      const data = isRecord(part) ? part : {};
      return typeof data.text === "string" ? [data.text] : typeof part === "string" ? [part] : [];
    });
    if (parts.length > 0) return parts.join("\n");
  }
  if (isRecord(content) && typeof content.text === "string") return content.text;
  return JSON.stringify(content);
}

/** 助手消息里的文字块，拼成一段。 */
export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((block) => (isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : [])).join("\n\n");
}

/** 断线、连不上这一类：不是服务器拒绝了请求，而是请求没送到或不知道有没有送到。 */
export function isTransient(error: unknown): boolean {
  if (isRecord(error) && typeof error.kind === "string") return false;
  if (error instanceof Error && error.name === "AbortError") return false;
  return error instanceof Error;
}
