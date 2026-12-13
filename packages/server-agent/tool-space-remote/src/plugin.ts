import { getService, provideService, requireService, type CordisContext } from "@actspace/cordis-adapter";
import { publish } from "@actspace/context-assembly";
import { VISITOR_EXECUTORS, TOOL_SPACE_SPACE_VIEW } from "@actspace/tool-space";
import { createInertSpaceRemoteSource, createSpaceRemoteSource } from "./context.js";
import { SPACE_REMOTE_HOST_PORT, SPACE_REMOTE_SESSIONS_VIEW } from "./port.js";
import { createSpaceRemoteTools } from "./tools.js";

export const inject = Object.freeze(["space.service", "session.runtime", "context.assembly"]);
const CONSUMER = "Space remote tools plugin";

export function apply(ctx: CordisContext): void {
  const port = getService(ctx, SPACE_REMOTE_HOST_PORT);
  if (!port) {
    provideService(ctx, VISITOR_EXECUTORS, { get: () => undefined });
    publish(ctx, "space-remote", () => createInertSpaceRemoteSource(), ["main"]);
    return;
  }
  const sessions = requireService(ctx, SPACE_REMOTE_SESSIONS_VIEW, CONSUMER);
  const spaces = requireService(ctx, TOOL_SPACE_SPACE_VIEW, CONSUMER);
  const entries = createSpaceRemoteTools(sessions, port);
  const visitors = new Map(entries.map(item => [item.definition.name, item.executor]));
  provideService(ctx, VISITOR_EXECUTORS, { get: name => visitors.get(name) });
  ctx.effect?.(() => () => visitors.clear(), "space-remote.executors");
  publish(ctx, "space-remote", () => createSpaceRemoteSource(sessions, id => !!spaces.sessionContext(id)));
}
