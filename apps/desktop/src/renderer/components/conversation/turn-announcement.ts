import { fromMarkdown } from "mdast-util-from-markdown";
import { hasReadableText, type MessageBlock } from "@actspace/shared";
import { sliceWholeChars } from "@actspace/shared/runtime-v2";
import { PARSE_OPTIONS } from "../messages/markdown-blocks";
import { finalReplyBlocks, type AssistantMessageBlock, type ConversationTurn } from "./turns";

// 一轮结束时念给读屏软件的那句话（front-中间消息区规范「读屏结构」）。纯函数：只看这一轮末尾的几条消息。

/** 播报里最多带这么多字符的回复源码：再长读屏软件要念很久，后面的内容按标题跳到回复里读。 */
export const ANNOUNCED_REPLY_SOURCE_CHARS = 2_000;

/**
 * 这一轮跑完后念什么：失败原因、已停止、收尾的提示行，或者最终回复的文字。
 * 没有可念的（压缩失败由那一块自己的 alert 念过了、还停在等模型的那一行）返回 null。
 */
export function turnEndAnnouncement(turn: ConversationTurn | undefined): string | null {
  if (!turn) return null;
  const last = lastOutcome(turn.messages);
  if (last?.kind === "error") return `运行失败：${last.content || last.title}`;
  if (last?.kind === "status") {
    if (last.id.endsWith(":model-wait") || last.id === "model-wait") return null;
    return last.content === "Stopped" ? "已停止" : last.content || null;
  }
  if (last?.kind === "context_compaction") return last.status === "completed" ? "上下文已压缩" : null;

  const { source, truncated } = replySource(finalReplyBlocks(turn.messages));
  if (!hasReadableText(source)) return "运行结束";
  const speech = speechTextFromMarkdown(source);
  if (!speech) return "回复完成";
  return `${truncated ? "回复完成，内容较长，只念开头" : "回复完成"}：${speech}`;
}

/** 这一轮最后一条消息。插件修改的结果行入队就显示，常常排在最终回复后面，不算这一轮的结果。 */
function lastOutcome(messages: readonly MessageBlock[]): MessageBlock | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.kind === "background_notice" && message.taskKind === "plugin-edit") continue;
    return message;
  }
  return undefined;
}

function replySource(reply: readonly AssistantMessageBlock[]): { source: string; truncated: boolean } {
  const parts: string[] = [];
  let budget = ANNOUNCED_REPLY_SOURCE_CHARS;
  let truncated = false;
  for (const block of reply) {
    if (budget <= 0) {
      truncated = true;
      break;
    }
    parts.push(sliceWholeChars(block.content, budget));
    if (block.content.length > budget) truncated = true;
    budget -= block.content.length + 2;
  }
  return { source: parts.join("\n\n"), truncated };
}

type MarkdownNode = { readonly type: string; readonly value?: string; readonly alt?: string | null; readonly children?: readonly MarkdownNode[] };

// 不念的节点：原始 HTML、分隔线、链接和脚注的定义、脚注引用。
const SILENT_NODES = new Set(["html", "thematicBreak", "definition", "footnoteDefinition", "footnoteReference"]);
const CLOSING_MARKS = /[)\]）】」』”’"']+$/;
const ENDS_WITH_PAUSE = /[。．.!?！？…:：;；,，、]$/;
const CJK_CHARACTER = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Markdown 回复念出来的文字：去掉标记，链接念文字不念地址，图片念说明，代码块只说「代码块」，表格一行一句。
 * 每一块（段落、标题、列表项、表格行）末尾没有标点时补一个句号，读屏软件在块之间才会停一下。
 */
export function speechTextFromMarkdown(source: string): string {
  const sentences: string[] = [];
  collectSentences(fromMarkdown(source, PARSE_OPTIONS), sentences);
  return sentences.join(" ");
}

function collectSentences(node: MarkdownNode, sentences: string[]): void {
  if (SILENT_NODES.has(node.type)) return;
  if (node.type === "code") {
    sentences.push("代码块。");
    return;
  }
  if (node.type === "tableRow") {
    const cells = (node.children ?? []).map(inlineText).filter(Boolean);
    if (cells.length > 0) sentences.push(endSentence(cells.join("，"), "。"));
    return;
  }
  if (node.type === "paragraph" || node.type === "heading") {
    const text = inlineText(node);
    if (text) sentences.push(endSentence(text));
    return;
  }
  for (const child of node.children ?? []) collectSentences(child, sentences);
}

function inlineText(node: MarkdownNode): string {
  return spokenText(node).replace(/\s+/g, " ").trim();
}

function spokenText(node: MarkdownNode): string {
  if (SILENT_NODES.has(node.type)) return "";
  if (node.type === "image" || node.type === "imageReference") return node.alt || "图片";
  if (node.type === "break") return " ";
  if (node.value !== undefined) return node.value;
  return (node.children ?? []).map(spokenText).join("");
}

/** 补的句号跟着这一句的文字走：有中文用「。」，没有用「.」；`stop` 指定时直接用它。 */
function endSentence(text: string, stop?: string): string {
  if (ENDS_WITH_PAUSE.test(text.replace(CLOSING_MARKS, ""))) return text;
  return text + (stop ?? (CJK_CHARACTER.test(text) ? "。" : "."));
}
