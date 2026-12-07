import { ACTSPACE_SERVICE_IDS, containNotification, emitNotification, getService, provideService, requireService, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { SPACE_SERVICE_ID, type AgentConfigSummary, type SpaceService } from "@actspace/shared";
import type { RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import { ROSTER_SERVICE } from "./service-keys.js";
import { AgentRoster } from "./service.js";

type OwnerEvent = { readonly type: string; readonly data: unknown };
type RosterSessions = {
  list(): Promise<readonly RuntimeSessionListItem[]>;
  listByAgent(agentId: string, input?: { readonly after?: string; readonly limit?: number }): Promise<{ readonly items: readonly RuntimeSessionListItem[]; readonly nextCursor?: string }>;
  getOpen(id: string): { readonly journal: { project<T>(key: symbol, initial: () => T, reduce: (state: T, event: OwnerEvent) => T): T } } | undefined;
};
export const ROSTER_HOST_VIEW = serviceView<{ readonly dataRoot: string; readonly ephemeral?: boolean }>(ACTSPACE_SERVICE_IDS.hostSession);
export const ROSTER_SESSIONS_VIEW = serviceView<RosterSessions>(ACTSPACE_SERVICE_IDS.sessionRuntime);
export const ROSTER_SPACES_VIEW = serviceView<Pick<SpaceService, "get" | "list">>(SPACE_SERVICE_ID);
/** The plugin edit flow of `agent.runtime`: its approved repository is where an Agent's enabled packages and own texts are. */
export const ROSTER_AGENT_RUNTIME_VIEW = serviceView<{ pluginEdits(): Promise<{ agentConfig(agentId: string): Promise<AgentConfigSummary> }> }>(ACTSPACE_SERVICE_IDS.agentRuntime);
export const inject = Object.freeze(["actspace.host.session", "session.runtime"] as readonly string[]);
export const ROSTER_CHANGED_EVENT = "space/roster-changed";
const OWNER_PROJECTION = Symbol.for("actspace.roster.session-owner");

export async function apply(ctx: CordisContext): Promise<void> {
  const host = requireService(ctx, ROSTER_HOST_VIEW, "Roster plugin");
  const sessions = requireService(ctx, ROSTER_SESSIONS_VIEW, "Roster plugin");
  const service = new AgentRoster({ dataRoot: host.dataRoot, ephemeral: host.ephemeral === true,
    listSessionsByAgent: (id, input) => sessions.listByAgent(id, input),
    getSpace: async id => {
      const spaces = getService(ctx, ROSTER_SPACES_VIEW);
      if (!spaces) throw new Error("Roster promotion requires space.service.");
      return (await spaces.get(id))?.space ?? null;
    },
    spacesOf: async id => {
      const spaces = getService(ctx, ROSTER_SPACES_VIEW);
      if (!spaces) return [];
      const memberships = [];
      for (const summary of await spaces.list()) {
        const detail = await spaces.get(summary.id);
        const member = detail?.space.members.find(member => member.agentId === id);
        if (detail && member) memberships.push({ spaceId: summary.id, spaceName: detail.space.name, sessionId: member.sessionId, role: "worker" as const });
      }
      return memberships;
    },
    // Looked up per call: agent.runtime mounts after the roster, and a Host without it (or a pinned run) has nothing to show.
    configOf: async id => {
      const runtime = getService(ctx, ROSTER_AGENT_RUNTIME_VIEW);
      if (!runtime) return { bundles: [], contextFiles: [] };
      try { return await (await runtime.pluginEdits()).agentConfig(id); }
      catch (error) { ctx.logger?.error("Roster could not read an Agent's configuration", error); return { bundles: [], contextFiles: [] }; }
    },
    onChange: change => emitNotification(ctx, ROSTER_CHANGED_EVENT, change),
    onObserverError: error => { ctx.logger?.error("Roster record or observer failed", error); },
  });
  const removes: Array<() => void> = [];
  // Listen before loading the startup index, so a concurrent owner change wins over the older snapshot.
  const changedDuringLoad = new Set<string>();
  let loading = true;
  const track = (id: string, owner: string | null) => { service.trackSession(id, owner); if (loading) changedDuringLoad.add(id); };
  const listen = (type: string, listener: (...args: never[]) => unknown) => {
    const remove = ctx.on?.(type, containNotification(ctx, listener as never) as never);
    if (typeof remove === "function") removes.push(remove as () => void);
  };
  listen("session/event", function (this: { sessionId?: string } | undefined, event: OwnerEvent) {
    if (this?.sessionId && event.type === "session/agent-set") track(this.sessionId, (event.data as { ownerAgentId: string | null }).ownerAgentId);
  });
  listen("session/created", (payload: { sessionId: string }) => {
    const live = sessions.getOpen(payload.sessionId);
    if (live) track(payload.sessionId, live.journal.project<string | null>(OWNER_PROJECTION, () => null,
      (owner, event) => event.type === "session/agent-set" ? (event.data as { ownerAgentId: string | null }).ownerAgentId : owner));
  });
  ctx.effect?.(() => async () => { for (const remove of removes) remove(); await service.dispose(); }, "roster");
  try {
    await service.ready();
    // Startup is a cold path: scan summaries once; every later permission check is an in-memory Map lookup.
    for (const item of await sessions.list()) if (!changedDuringLoad.has(item.sessionId)) service.trackSession(item.sessionId, item.ownerAgentId ?? null);
    loading = false;
    changedDuringLoad.clear();
    provideService(ctx, ROSTER_SERVICE, service);
  } catch (error) {
    for (const remove of removes.splice(0)) remove();
    await service.dispose();
    throw error;
  }
}
