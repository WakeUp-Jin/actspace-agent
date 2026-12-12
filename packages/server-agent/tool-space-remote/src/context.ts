import type { ContextSource } from "@actspace/context-engine";
import type { ServiceOf } from "@actspace/cordis-adapter";
import { isSpaceMemberSession, SPACE_REMOTE_TOOL_NAMES } from "./gate.js";
import { TOOL_SPACE_REMOTE_PLUGIN_ID } from "./manifest.js";
import type { SPACE_REMOTE_SESSIONS_VIEW, SpaceRemoteHostPort } from "./port.js";

/**
 * 一个上下文源：按会话文件头的 `space` 给工具，把这一轮的 `spaceContext.system` 接在系统提示后，通知放在补充里（引擎只在文字变了才追加，压缩后重挂最新一版）。
 * 没有 `space` 文件头的会话：四个同名工具都滤掉，对话里不多一个字。
 */
export function createSpaceRemoteSource(sessions: ServiceOf<typeof SPACE_REMOTE_SESSIONS_VIEW>, port: Pick<SpaceRemoteHostPort, "turnContext" | "route">, local: (sessionId: string) => boolean): ContextSource {
  return {
    id: "space-remote",
    owner: TOOL_SPACE_REMOTE_PLUGIN_ID,
    order: 1000,
    criticality: "optional",
    fields: ["system", "supplements", "tools"],
    get: (context, write) => {
      const sessionId = context.request.sessionId;
      if (local(sessionId)) return;
      const member = isSpaceMemberSession(sessions.getOpen(sessionId)?.header.space, port.route(sessionId));
      if (!member) {
        write({ tools: context.content.tools.filter(tool => !SPACE_REMOTE_TOOL_NAMES.has(tool.name)) });
        return;
      }
      const turn = port.turnContext(sessionId);
      if (!turn) return;
      write({
        system: { sections: [{ id: "space-remote", owner: TOOL_SPACE_REMOTE_PLUGIN_ID, order: 4900, content: turn.system }], modelFacts: [] },
        ...(turn.notices === undefined ? {} : { supplements: [{ id: "space-board", owner: TOOL_SPACE_REMOTE_PLUGIN_ID, text: turn.notices, sourceEventSeq: -1, afterEventSeq: -1 }] }),
      });
    },
  };
}

/** 没有服务器端口（桌面端等）：清单声明了这个上下文源，所以照样登记一个什么也不写的。 */
export function createInertSpaceRemoteSource(): ContextSource {
  return { id: "space-remote", owner: TOOL_SPACE_REMOTE_PLUGIN_ID, order: 1000, criticality: "optional", fields: [], get: () => {} };
}
