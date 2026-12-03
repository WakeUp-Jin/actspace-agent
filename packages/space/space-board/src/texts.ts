import type { BoardNotice, ContextTextRegistration } from "@actspace/shared";

/**
 * 给模型看的文字集中在这里。看板服务不直接对模型说话：通知怎么写进对话由 `tool-space` 的上下文来源负责（带成员名字），
 * 那里的文字登记在 tool-space 的 `texts.ts`。所以这里没有要登记的条目。
 */
export const TEXTS = [] as const satisfies readonly ContextTextRegistration[];

/** 草稿（I 统一改）：`BoardNoticeDigest.text` 里每条通知一行，没有成员名字可查时用 agentId。 */
export function noticeLine(notice: BoardNotice): string {
  const author = notice.author.kind === "coordinator" ? "协调 Agent" : notice.author.agentId;
  return `- ${notice.id} · ${author} · ${notice.createdAt}：${notice.text}`;
}
