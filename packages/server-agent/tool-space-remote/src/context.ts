import type { ContextSource } from "@actspace/context-engine";
import type { ServiceOf } from "@actspace/cordis-adapter";
import { isSpaceMemberSession, SPACE_REMOTE_TOOL_NAMES } from "./gate.js";
import { TOOL_SPACE_REMOTE_PLUGIN_ID } from "./manifest.js";
import type { BoardNoticeDigest, ContextTextGetter, SpaceSessionContext } from "@actspace/shared";
import { TEXTS, renderBoardNotices, renderSpaceContext } from "@actspace/tool-space";
import type { SPACE_REMOTE_SESSIONS_VIEW } from "./port.js";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Only render visitor information for the bound Space. The sender cannot select the role or a local worktree. */
function promptData(value: unknown, spaceId: string): value is { space: SpaceSessionContext; board: BoardNoticeDigest } {
  if (!record(value) || !record(value.space) || !record(value.board)) return false;
  const { space, board } = value;
  return space.spaceId === spaceId && space.role === "worker" && !space.worktree && !space.archived
    && typeof space.spaceName === "string" && typeof space.instructions === "string"
    && record(space.self) && typeof space.self.name === "string" && typeof space.self.agentId === "string"
    && Array.isArray(space.members) && space.members.every(m => record(m) && typeof m.agentId === "string"
      && typeof m.name === "string" && typeof m.description === "string" && typeof m.local === "boolean")
    && typeof board.version === "number" && Array.isArray(board.notices)
    && board.notices.every(n => record(n) && typeof n.id === "string" && typeof n.text === "string"
      && typeof n.createdAt === "string" && record(n.author) && (n.author.kind === "coordinator"
        || (n.author.kind === "worker" && typeof n.author.agentId === "string")));
}

/** Read the active task projection on each request. A queued task cannot overwrite the current prompt. */
export function createSpaceRemoteSource(
  sessions: Pick<ServiceOf<typeof SPACE_REMOTE_SESSIONS_VIEW>, "getOpen" | "activeMemberCall">,
  local: (sessionId: string) => boolean,
  getText?: ContextTextGetter,
): ContextSource {
  const role = (id: string) => getText?.(id, {}) ?? TEXTS.find(text => text.id === id)?.text;
  return {
    id: "space-remote",
    owner: TOOL_SPACE_REMOTE_PLUGIN_ID,
    order: 1000,
    criticality: "optional",
    fields: ["system", "supplements", "tools"],
    get: (context, write) => {
      const sessionId = context.request.sessionId;
      if (local(sessionId)) return;
      const ref = sessions.getOpen(sessionId)?.header.space;
      if (!ref || !isSpaceMemberSession(ref)) {
        write({ tools: context.content.tools.filter(tool => !SPACE_REMOTE_TOOL_NAMES.has(tool.name)) });
        return;
      }
      const data = sessions.activeMemberCall(sessionId)?.context;
      const system = [role("system/space/worker"), role("system/space/server-member")].join("\n\n");
      const section = { id: "space-remote", owner: TOOL_SPACE_REMOTE_PLUGIN_ID, order: 4900, content: system };
      const supplement = (id: string, text: string) => ({ id, owner: TOOL_SPACE_REMOTE_PLUGIN_ID, text, sourceEventSeq: -1, afterEventSeq: -1 });
      const supplements: ReturnType<typeof supplement>[] = [];
      if (promptData(data, ref.spaceId)) {
        supplements.push(supplement("space-info", renderSpaceContext(data.space, getText)));
        const notices = renderBoardNotices(data.board, data.space, getText);
        if (notices !== undefined) supplements.push(supplement("space-board", notices));
      }
      write({ system: { sections: [section], modelFacts: [] }, supplements });
    },
  };
}

/** 没有服务器端口（桌面端等）：清单声明了这个上下文源，所以照样登记一个什么也不写的。 */
export function createInertSpaceRemoteSource(): ContextSource {
  return { id: "space-remote", owner: TOOL_SPACE_REMOTE_PLUGIN_ID, order: 1000, criticality: "optional", fields: [], get: () => {} };
}
