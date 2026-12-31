import { METHODS, type Registry } from "@actspace/host-methods";
import { registerSpace } from "./host.js";
import { AgentApplication, APPLICATION_AGENT_RUNTIME_VIEW, APPLICATION_SESSIONS_VIEW } from "@actspace/agent-service";
import {
  containNotification,
  getService,
  provideService,
  requireService,
  serviceKey,
  serviceView,
  ACTSPACE_SERVICE_IDS,
  type CordisContext,
} from "@actspace/cordis-adapter";
import { ROSTER_MODELS_VIEW, ROSTER_SERVICE } from "@actspace/roster";
import { SPACE_BOARD_SERVICE } from "@actspace/space-board";
import {
  homePath,
  CONTEXT_TEXTS_SERVICE_ID,
  SUBSCRIPTION_SERVICE_ID,
  type ContextTextsService,
  type HostWorktreePort,
  type SubscriptionService,
} from "@actspace/shared";
import { coreEvent } from "@actspace/shared/runtime-v2";
import { CONNECTIONS } from "@actspace/connections/service-keys";
import { SPACE_SERVICE } from "./service-keys.js";
import { TEXTS } from "./texts.js";
import { memberTools, type MemberFilePort } from "./member-tools.js";
import { stopSessionWork } from "./members.js";
import { SpaceManager } from "./service.js";
import type { SpaceRuntimePort } from "./ports.js";

export const SPACE_METHODS_VIEW = serviceView<Registry>(METHODS);
export const SPACE_USAGE_VIEW = serviceView<{ getSpaceUsage(id: string, records: Iterable<import("@actspace/shared/host-protocol").CallRecord>): Promise<import("@actspace/shared").SpaceUsageStats> }>("stats.read-model");
export const SPACE_HOST_VIEW = serviceView<{
  readonly dataRoot: string;
  readonly workspaceRoot: string;
  readonly worktrees?: HostWorktreePort;
}>(
  ACTSPACE_SERVICE_IDS.hostSession,
);
export const SPACE_SUBSCRIPTION_VIEW =
  serviceView<Pick<SubscriptionService, "setSpaceArchived" | "forgetSpace" | "observe" | "listProposals">>(SUBSCRIPTION_SERVICE_ID);
export const SPACE_TEXTS_RUNTIME_VIEW = serviceView<{ contextTextsForSession(sessionId: string): Promise<import("@actspace/shared").ContextTextGetter> }>(ACTSPACE_SERVICE_IDS.agentRuntime);
export const inject = Object.freeze([
  "space.roster",
  "space.board",
  "actspace.host.session",
  "session.runtime",
  "context.texts",
] as readonly string[]);
export async function apply(ctx: CordisContext): Promise<void> {
  const texts = requireService(ctx, serviceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), "Space plugin");
  for (const entry of TEXTS) ctx.effect?.(() => texts.register(entry), "space.text");
  const roster = requireService(ctx, ROSTER_SERVICE, "Space plugin");
  const board = requireService(ctx, SPACE_BOARD_SERVICE, "Space plugin");
  const host = requireService(ctx, SPACE_HOST_VIEW, "Space plugin");
  const sessions = requireService(ctx, APPLICATION_SESSIONS_VIEW, "Space plugin");
  const runtime = (): SpaceRuntimePort => {
    const runs = requireService(ctx, APPLICATION_AGENT_RUNTIME_VIEW, "Space operation").runs;
    const application = new AgentApplication(ctx, "Space operation");
    return {
      create: async (workDir, ownership, worktree) =>
        (await application.createMainSession(undefined, workDir, "agent", worktree, undefined, ownership)).sessionId,
      open: async (id) => sessions.getOpen(id) ?? (await sessions.resume(id)),
      prepare: async (session, model) => {
        if (!model) return runs.configure(session.header.sessionId, { model: null });
        const {
          model: _oldModel,
          connectionId: _oldConnection,
          thinkingEnabled: _oldThinking,
          reasoningEffort: _oldEffort,
          ...configuration
        } = runs.configuration(session.header.sessionId);
        await runs.configure(session.header.sessionId, {
          ...configuration,
          model: model.model, ...(model.connectionId ? { connectionId: model.connectionId } : {}),
          ...(model?.thinking
            ? {
                thinkingEnabled: model.thinking !== "off",
                ...(model.thinking !== "off" ? { reasoningEffort: model.thinking } : {}),
              }
            : {}),
        });
      },
      clearModelOverride: async session => {
        const prior = sessions.snapshot(session).modelSelection;
        if (!prior) return;
        const set = async (selection: typeof prior | null) => {
          await session.append(coreEvent("session/model-set", { selection }));
          await session.flush();
        };
        await set(null);
        return () => set(prior);
      },
      wakeSession: (id, options) => runs.service.wakeSession(id, options),
      wakePendingSessions: (ids, options) => runs.service.wakePendingSessions(ids, options),
      hold: (id) => runs.service.hold(id),
      stopRun: (id, runId) => runs.service.stop(id, runId),
      stop: (id) => stopSessionWork(requireService(ctx, APPLICATION_AGENT_RUNTIME_VIEW, "Space operation"), id),
      archive: async (id) => {
        const session = sessions.getOpen(id) ?? (await sessions.resume(id));
        await session.append(coreEvent("session/archived-set", { archived: true }));
        await session.flush();
      },
      transcriptPath: (id) => homePath(host.dataRoot, "sessions", id, "transcript.md"),
      workspace: async (id, workDir) => {
        await application.updateSessionWorkspace(id, workDir);
      },
      setPermissionMode: async (id, mode) => {
        await application.updateSessionPermissionMode(id, mode);
      },
    };
  };
  const service = new SpaceManager({
    dataRoot: host.dataRoot,
    roster,
    board,
    runtime,
    defaultWorkDir: host.workspaceRoot,
    models: () => getService(ctx, ROSTER_MODELS_VIEW)?.listUsableModels() ?? [],
    getText: (id, variables) => texts.get(id, variables),
    textsForSession: sessionId => requireService(ctx, SPACE_TEXTS_RUNTIME_VIEW, "Space delivery").contextTextsForSession(sessionId),
    subscriptions: () => getService(ctx, SPACE_SUBSCRIPTION_VIEW),
    worktrees: () => host.worktrees,
    connections: () => getService(ctx, CONNECTIONS),
    // The cordis logger only has `error`; a fallback is not a failure, so the line says so.
    onNote: (message) => ctx.logger?.error(`Space note (not an error): ${message}`),
    onError: (error) => ctx.logger?.error("Space operation failed", error),
  });
  const removes: Array<() => void> = [];
  const remove = ctx.on?.(
    "session/event",
    containNotification(ctx, function (this: { sessionId?: string } | undefined, event: { type: string; data?: unknown }) {
      // Body streaming never enters the Space event channel.
      if (
        this?.sessionId &&
        (event.type.startsWith("plugin/actspace.agent-service/") ||
          event.type === "permission/asked" ||
          event.type === "permission/decided" ||
          event.type === "agent/inbox/spliced" ||
          // Only a finished `present` call matters (delivery record); every other tool result stays out of the Space channel.
          (event.type === "tool/result" && (event.data as { name?: unknown } | null)?.name === "present"))
      ) {
        void service
          .sessionChanged(this.sessionId)
          .catch((error) => ctx.logger?.error("Space session observation failed", error));
      }
    }),
  );
  if (typeof remove === "function") removes.push(remove as () => void);
  ctx.effect?.(
    () => async () => {
      for (const unsubscribe of removes) unsubscribe();
      await service.dispose();
    },
    "space",
  );
  await service.ready();
  const registry = getService(ctx, SPACE_METHODS_VIEW);
  if (registry) removes.push(registerSpace(registry, service, board, id =>
    requireService(ctx, SPACE_USAGE_VIEW, "Space usage").getSpaceUsage(id, service.memberCalls(id))));
  const installMemberTools = () => {
    const connection = getService(ctx, CONNECTIONS);
    const files = getService(ctx, serviceKey<MemberFilePort>("actspace.host.space-remote"));
    if (!connection || !files) return;
    const {peers,calls} = connection;
    removes.push(files.bind({
      online: id => peers.online().some(p => p.pairingId === id),
      send: operation => calls.send(operation),
    }));
    removes.push(calls.setMemberHandler(memberTools(service,board,calls,peers.localHostId(),files,
      id => new AgentApplication(ctx, "Space file transfer").inspectSession(id))));
  };
  if (registry?.onProfileReady) removes.push(registry.onProfileReady(installMemberTools));
  else installMemberTools();
  provideService(ctx, SPACE_SERVICE, service);
  // A caller can explicitly start recovery after Host mount. Calls during mount never inject agent.runtime.
  if (getService(ctx, APPLICATION_AGENT_RUNTIME_VIEW)) await service.start();
}
