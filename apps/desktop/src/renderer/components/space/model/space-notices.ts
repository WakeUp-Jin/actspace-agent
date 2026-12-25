// Space 通知（会话读到的 Space 消息，`taskKind: "space"`）的纯函数：去包装的原文、发信人、「信的原文」索引。不碰 store，不依赖 React。
import { agentMessageBody, type MessageBlock } from "@actspace/shared";
import { isSpaceNotice } from "../../conversation/turns";

type BackgroundNoticeBlock = Extract<MessageBlock, { kind: "background_notice" }>;

/** 通知的 taskId 是 `space:<流水 id>`。 */
const SPACE_NOTICE_PREFIX = "space:";

/** 这条通知对应的消息流水 id；不是 Space 通知返回 undefined。 */
export function spaceNoticeMessageId(notice: Pick<BackgroundNoticeBlock, "taskId">): string | undefined {
  return notice.taskId.startsWith(SPACE_NOTICE_PREFIX) ? notice.taskId.slice(SPACE_NOTICE_PREFIX.length) : undefined;
}

const XML_ENTITIES: Readonly<Record<string, string>> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
/** 投递时包装转义过 `& < > " '`，这里还原。 */
export const unescapeXml = (text: string): string => text.replace(/&(?:amp|lt|gt|quot|apos);/g, (entity) => XML_ENTITIES[entity] ?? entity);

/** `<agent_message from="名字" role="…">` 里的发信人；不是这种包装返回 undefined。 */
export function spaceNoticeSender(content: string): string | undefined {
  const from = /^\s*<agent_message\b[^>]*?\sfrom="([^"]*)"/.exec(content)?.[1];
  return from === undefined ? undefined : unescapeXml(from);
}

/** 外部消息的包装：`<external_event …>` 开头和 `</external_event>` 结尾；只去这两处。 */
function externalEventBody(content: string): string {
  return /^\s*<external_event\b[^>]*>\n?([\s\S]*?)\n?<\/external_event>\s*$/.exec(content)?.[1] ?? content;
}

/** 展开后看的正文：去掉包装；信和结果通知还原转义。 */
export function spaceNoticeBody(notice: Pick<BackgroundNoticeBlock, "status" | "content">): string {
  return notice.status === "external" ? externalEventBody(notice.content) : unescapeXml(agentMessageBody(notice.content));
}

/** Space 以外打开这条会话时的一行标题：「{发信人} 发来消息」，外部消息「外面来的消息」。 */
export function spaceNoticeLabel(notice: Pick<BackgroundNoticeBlock, "status" | "content">): string {
  if (notice.status === "external") return "外面来的消息";
  return `${spaceNoticeSender(notice.content) ?? "Space 里的成员"} 发来消息`;
}

/**
 * 「信的原文」索引：流水 id → 这封信或外部消息被读到时的原文（去包装、还原转义）。
 * 结果通知用流水里的预览（原文是发给协调 Agent 的整段模板）。
 */
export type SpaceNoticeIndex = {
  readonly bodies: ReadonlyMap<string, string>;
  /** 上次扫到的消息数和第一条消息：只在末尾追加时，下次只看新增的部分。 */
  readonly scanned: number;
  readonly first: MessageBlock | undefined;
};
export const EMPTY_NOTICE_INDEX: SpaceNoticeIndex = { bodies: new Map(), scanned: 0, first: undefined };

/**
 * 更新索引。工作量和这次新增的消息数成正比（只在开头换了——更早的历史加载、回退——或变短时重扫）：
 * 通知一旦写进会话就不再变，所以流式片段改的末尾那条不会漏，也不会让旧条目变错。
 */
export function indexSpaceNotices(previous: SpaceNoticeIndex, messages: readonly MessageBlock[]): SpaceNoticeIndex {
  const first = messages[0];
  const append = previous.first === first && messages.length >= previous.scanned;
  const from = append ? previous.scanned : 0;
  let bodies: Map<string, string> | null = null;
  for (let index = from; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message || !isSpaceNotice(message) || (message.status !== "agent" && message.status !== "external")) continue;
    const id = spaceNoticeMessageId(message);
    if (id === undefined) continue;
    bodies ??= new Map(append ? previous.bodies : []);
    const body = spaceNoticeBody(message);
    // 外部消息包装里的第一行是给模型看的「这是外部内容」提示，不是对方说的话。
    bodies.set(id, message.status === "external" ? body.replace(/^[^\n]*\n/, "") : body);
  }
  if (bodies === null && append && previous.scanned === messages.length) return previous;
  return { bodies: bodies ?? (append ? previous.bodies : new Map()), scanned: messages.length, first };
}
