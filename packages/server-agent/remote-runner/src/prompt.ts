import type { ContextTextGetter, SpaceBoardService, SpaceService } from "@actspace/shared";
import { renderBoardNotices, renderSpaceContext } from "@actspace/tool-space";
import type { RemotePrompt } from "./types.js";

export type RemotePromptPorts = {
  readonly spaces: Pick<SpaceService, "sessionContext">;
  readonly board: Pick<SpaceBoardService, "read" | "noticeDigest">;
  readonly getText?: ContextTextGetter;
  /** 由调用方（插件）持有，见 `createRemotePromptState`。 */
  readonly state: RemotePromptState;
};

/** 「给过什么」的记录：每个 Space 会话上次给过的看板通知文字（内容没变就不再给）、读过看板的 Space。由调用方持有，重启后多给一次。 */
export type RemotePromptState = {
  readonly givenNotices: Map<string, string>;
  readonly boardRead: Set<string>;
};
export function createRemotePromptState(): RemotePromptState {
  return { givenNotices: new Map(), boardRead: new Set() };
}

const ROLE_TEXT_ID = "system/space/worker";
export const SERVER_MEMBER_TEXT_ID = "system/space/server-member";
const ROLE_FALLBACK = "你是这个 Space 的一名成员，不是负责人。Space 的名字、说明和成员名单在对话里。";
/** 设计 6.2 那句固定的话：成员在服务器上，看不到电脑上的文件。文字登记在 tool-space 的 texts 里时取登记的，没登记用这一份。 */
export const SERVER_MEMBER_FALLBACK = "你运行在服务器上，看不到电脑上的文件。要把服务器上的文件交给电脑，用 send_file；协调 Agent 会把电脑上的文件发到你的工作区里。";

function text(getText: ContextTextGetter | undefined, id: string, fallback: string): string {
  if (getText) {
    try {
      const value = getText(id, {});
      if (typeof value === "string" && value.length > 0) return value;
    } catch { /* 没登记就用本文件的那份 */ }
  }
  return fallback;
}

/**
 * 给服务器上那一轮的 Space 上下文（规范第 6.2 节）：角色、该怎么做事，Space 的名字、说明、成员名单和它自己是谁，
 * 一句固定的话，随每一轮的 `spaceContext.system` 带过去；看板通知内容变了才给（`spaceContext.notices`）。
 * 取自本机 Worker 同一处，所以名单和说明每一轮都是新的。
 */
export async function buildRemotePrompt(sessionId: string, ports: RemotePromptPorts): Promise<RemotePrompt | undefined> {
  const info = ports.spaces.sessionContext(sessionId);
  if (info === undefined || info.archived) return undefined;
  const system = [
    text(ports.getText, ROLE_TEXT_ID, ROLE_FALLBACK),
    text(ports.getText, SERVER_MEMBER_TEXT_ID, SERVER_MEMBER_FALLBACK),
    renderSpaceContext(info, ports.getText),
  ].join("\n\n");
  if (!ports.state.boardRead.has(info.spaceId)) {
    await ports.board.read(info.spaceId);
    ports.state.boardRead.add(info.spaceId);
  }
  const notices = renderBoardNotices(ports.board.noticeDigest(info.spaceId), info, ports.getText);
  const changed = notices !== undefined && ports.state.givenNotices.get(sessionId) !== notices;
  if (changed) ports.state.givenNotices.set(sessionId, notices);
  return { system, ...(changed ? { notices } : {}) };
}
