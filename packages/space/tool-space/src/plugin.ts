import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { getService, provideService, requireService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import { TOOL_RUNTIME_SERVICE } from "@actspace/tool-runtime";
import { publish } from "@actspace/context-assembly";
import { NO_SPACE_TOOLS, spaceToolPlan } from "./gate.js";
import {
  TOOL_SPACE_BOARD_VIEW,
  TOOL_SPACE_ENGINE_AVAILABILITY,
  TOOL_SPACE_REMOTE_PORT,
  TOOL_SPACE_ROSTER_VIEW,
  TOOL_SPACE_SERVICE,
  TOOL_SPACE_SESSIONS_VIEW,
  TOOL_SPACE_SPACE_VIEW,
  TOOL_SPACE_SUBSCRIPTION_VIEW,
  TOOL_SPACE_TRANSCRIPT_VIEW,
  type ToolSpaceService,
} from "./service-keys.js";
import { TEXTS } from "./texts.js";
import { registerSpaceTools } from "./tools.js";
import { createSpaceSource, watchRoster } from "./context.js";

export const inject = Object.freeze([
  "context.texts",
  "tools.runtime",
  "session.runtime",
  "space.roster",
  "space.service",
  "space.board",
  "context.assembly",
]);
const CONSUMER = "Space tools plugin";
export function apply(ctx: CordisContext): void {
  const sessions = requireService(ctx, TOOL_SPACE_SESSIONS_VIEW, CONSUMER);
  const spaces = requireService(ctx, TOOL_SPACE_SPACE_VIEW, CONSUMER);
  const board = requireService(ctx, TOOL_SPACE_BOARD_VIEW, CONSUMER);
  const roster = requireService(ctx, TOOL_SPACE_ROSTER_VIEW, CONSUMER);
  const tools = requireService(ctx, TOOL_RUNTIME_SERVICE, CONSUMER);
  const texts = requireService(ctx, serviceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), CONSUMER);
  if (!ctx.effect) throw new Error("Space tools plugin requires effect.");
  for (const entry of TEXTS) ctx.effect(() => texts.register(entry), "space-tools.text");
  // 服务器的 Host 给了 `tool-space-remote` 的端口：Space 成员的工具归它，这里只留 `session_history`（不然同名工具装不上）。
  const historyOnly = getService(ctx, TOOL_SPACE_REMOTE_PORT) !== undefined;
  const service: ToolSpaceService = Object.freeze({
    planFor: (sessionId: string) => {
      if (historyOnly) return spaceToolPlan(undefined, roster.ownerOf(sessionId) !== undefined);
      const header = sessions.getOpen(sessionId)?.header;
      return header === undefined
        ? NO_SPACE_TOOLS
        : spaceToolPlan(header.space, roster.ownerOf(sessionId) !== undefined);
    },
  });
  const registrations = registerSpaceTools(
    tools,
    service,
    {
      spaces,
      board,
      // Both are optional Host capabilities: looked up when a tool runs, so a Host without them still loads this plugin.
      subscription: () => getService(ctx, TOOL_SPACE_SUBSCRIPTION_VIEW),
      transcript: () => getService(ctx, TOOL_SPACE_TRANSCRIPT_VIEW),
      ownerOf: (sessionId) => roster.ownerOf(sessionId),
      agentOf: (agentId) => roster.get(agentId),
      engineAvailability: () => getService(ctx, TOOL_SPACE_ENGINE_AVAILABILITY),
    },
    (id, variables) => texts.get(id, variables),
    { historyOnly },
  );
  ctx.effect(
    () => async () => {
      for (const handle of registrations) await handle.dispose();
    },
    "space-tools",
  );
  const rosterWatch = watchRoster(roster);
  ctx.effect(() => () => rosterWatch.dispose(), "space-tools.roster-watch");
  publish(
    ctx,
    "space",
    () => createSpaceSource(service, spaces, board, rosterWatch, (id, variables) => texts.get(id, variables), { historyOnly }),
    ["main", "subagent", "fork"],
  );
  provideService(ctx, TOOL_SPACE_SERVICE, service);
}
