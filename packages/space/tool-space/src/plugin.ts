import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { provideService, requireService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import { TOOL_RUNTIME_SERVICE } from "@actspace/tool-runtime";
import { NO_SPACE_TOOLS, spaceToolPlan } from "./gate.js";
import { TOOL_SPACE_BOARD_VIEW, TOOL_SPACE_ROSTER_VIEW, TOOL_SPACE_SERVICE, TOOL_SPACE_SESSIONS_VIEW, TOOL_SPACE_SPACE_VIEW, type ToolSpaceService } from "./service-keys.js";
import { TEXTS } from "./texts.js";

export const inject = Object.freeze(["context.texts", "tools.runtime", "session.runtime", "space.roster", "space.service", "space.board"]);

const CONSUMER = "Space tools plugin";

/**
 * 骨架：判断「这条会话在不在 Space 里」并提供给后面的包用，现在不注册任何工具、不挂任何提示。
 * Harness 里的工具对所有会话一视同仁，所以 E、F 注册工具时要用 `service.planFor(sessionId)` 在调用处和提示挂载处把关：
 * 没有 `space` 文件头的会话看不到、也调不了这些工具。
 */
export function apply(ctx: CordisContext): void {
  const sessions = requireService(ctx, TOOL_SPACE_SESSIONS_VIEW, CONSUMER);
  requireService(ctx, TOOL_SPACE_SPACE_VIEW, CONSUMER);
  requireService(ctx, TOOL_SPACE_BOARD_VIEW, CONSUMER);
  requireService(ctx, TOOL_SPACE_ROSTER_VIEW, CONSUMER);
  requireService(ctx, TOOL_RUNTIME_SERVICE, CONSUMER);
  const texts = requireService(ctx, serviceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), CONSUMER);
  if (!ctx.effect) throw new Error("Space tools plugin text registration requires effect.");
  for (const entry of TEXTS) ctx.effect(() => texts.register(entry), "space-tools.text");
  const service: ToolSpaceService = Object.freeze({
    planFor: (sessionId: string) => {
      const header = sessions.getOpen(sessionId)?.header;
      return header === undefined ? NO_SPACE_TOOLS : spaceToolPlan(header.space);
    },
  });
  provideService(ctx, TOOL_SPACE_SERVICE, service);
}
