import { sessionAgentOwner, CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { getService, provideService, requireService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import { TOOL_RUNTIME_SERVICE } from "@actspace/tool-runtime";
import { publish } from "@actspace/context-assembly";
import { NO_SPACE_TOOLS, spaceToolPlan } from "./gate.js";
import {
  TOOL_SPACE_BOARD_VIEW,
  TOOL_SPACE_ENGINE_AVAILABILITY,
  TOOL_SPACE_REMOTE_PORT,
  VISITOR_EXECUTORS,
  TOOL_SPACE_ROSTER_VIEW,
  TOOL_SPACE_SERVICE,
  TOOL_SPACE_SESSIONS_VIEW,
  TOOL_SPACE_SPACE_VIEW,
  TOOL_SPACE_SUBSCRIPTION_VIEW,
  TOOL_SPACE_TRANSCRIPT_VIEW,
  type ToolSpaceService,
} from "./service-keys.js";
import { SERVER_WORKER_TOOL_DEFINITIONS } from "./definitions.js";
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
  const port = getService(ctx, TOOL_SPACE_REMOTE_PORT);
  const visitors = () => getService(ctx, VISITOR_EXECUTORS);
  // One lookup per request and execution. A local membership always wins, including archived Spaces.
  const service: ToolSpaceService = Object.freeze({
    planFor: (sessionId: string) => {
      const header = sessions.getOpen(sessionId)?.header;
      if (!header) return NO_SPACE_TOOLS;
      const turnOwner = getService(ctx, TOOL_SPACE_TRANSCRIPT_VIEW)?.turnOwner(sessionId);
      const owned = sessionAgentOwner(roster.ownerOf(sessionId), turnOwner) !== undefined;
      const local = spaces.sessionContext(sessionId);
      if (local) {
        if (local.spaceId !== header.space?.spaceId || local.role !== header.space.role) return NO_SPACE_TOOLS;
        return spaceToolPlan(header.space, owned);
      }
      const plan = spaceToolPlan(undefined, owned);
      if (header.space?.role !== "worker" || !port || header.space.binding?.spaceId !== header.space.spaceId || !visitors()?.get("message_agents")) return plan;
      return { ...plan, active: true, visitor: true, role: header.space.role, spaceId: header.space.spaceId,
        tools: [...plan.tools, ...SERVER_WORKER_TOOL_DEFINITIONS.map(item => item.name)] };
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
    { visitors, remote: !!port },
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
    () => createSpaceSource(service, spaces, board, rosterWatch, (id, variables) => texts.get(id, variables)),
    ["main", "subagent", "fork"],
  );
  provideService(ctx, TOOL_SPACE_SERVICE, service);
}
