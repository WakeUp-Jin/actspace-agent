import { getService as optionalService, serviceKey as methodKey } from "@actspace/cordis-adapter";
import { METHODS, type Registry as MethodRegistry } from "@actspace/host-methods";
import { registerEvolutionMethods } from "./host-methods.js";
import { CONTEXT_TEXTS_SERVICE_ID, ROSTER_SERVICE_ID, type ContextTextsService, type RosterService } from "@actspace/shared";
import { requireService as requireTextsService, serviceKey as textsServiceKey } from "@actspace/cordis-adapter";
import { TEXTS } from "./texts.js";
import { AgentApplication } from "@actspace/agent-service";
import { ACTSPACE_SERVICE_IDS, getService, provideService, serviceView, requireService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import { HARNESS_EVALUATION_SERVICE } from "@actspace/harness-evaluation/types";
import type { PluginEdits } from "@actspace/plugin-manager";
import { SESSION_TRANSCRIPT_SERVICE } from "@actspace/session-transcript";
import { STATS_READ_MODEL_SERVICE } from "@actspace/stats-read-model/types";
import { HarnessEvolution } from "./service.js";
import { contextSource, historySource, InputSourceRegistry, metricsSource, sessionsSource, HARNESS_INPUT_SOURCES_SERVICE } from "./sources.js";
import { HARNESS_EVOLUTION_SERVICE } from "./types.js";

/** 数据目录：和 Agent factory 一样，只读取现有 Session Host 端口的数据目录。 */
export const HARNESS_ENGINEER_HOST_VIEW = serviceView<{ readonly dataRoot: string }>(ACTSPACE_SERVICE_IDS.hostSession);
/** 修改流程的入口。`PluginEdits` 在 Host 里首次用到才创建，调度插件启动时调用一次，处于评估中的修改重启后才会重新评估。 */
export const HARNESS_ENGINEER_AGENT_RUNTIME_VIEW = serviceView<{ pluginEdits(): Promise<PluginEdits>; readonly harnesses?: { running(agentId?: string): unknown | undefined } }>(ACTSPACE_SERVICE_IDS.agentRuntime);

/** Host 的诊断出口：后台出错（修改流程、一次运行）记在这里，没人在等它们的结果。 */
export const HARNESS_ENGINEER_DIAGNOSTIC_VIEW = serviceView<{ readonly onHarnessDiagnostic?: (error: unknown) => void }>(ACTSPACE_SERVICE_IDS.hostAgent);

const ROSTER = serviceKey<RosterService>(ROSTER_SERVICE_ID);

export const inject = Object.freeze(["context.texts", "actspace.host.session", "session.runtime", "agent.runtime"]);

export function apply(ctx: CordisContext): void | Promise<void> {
  const host = getService(ctx, HARNESS_ENGINEER_HOST_VIEW);
  const runtime = getService(ctx, HARNESS_ENGINEER_AGENT_RUNTIME_VIEW);
  if (!host || !runtime) throw new Error("Harness 自进化需要会话 Host 的数据目录和 Agent Runtime。");
  // 和命令行的一次性运行、桌面端是同一条路：`createMainSession`、`submitTask`。
  const application = new AgentApplication(ctx, "harness-engineer");
  const registry = new InputSourceRegistry();
  const transcripts = () => getService(ctx, SESSION_TRANSCRIPT_SERVICE);
  const edits = () => runtime.pluginEdits();
  registry.register(sessionsSource({ transcripts, listSessions: () => application.listSessions() }));
  registry.register(metricsSource({ stats: () => getService(ctx, STATS_READ_MODEL_SERVICE) }));
  const texts = (agentId?: string) => {
    if (runtime.harnesses?.running(agentId) === undefined) return undefined;
    const hub = requireService(ctx, serviceKey<{ view(harnessId: string): import("@actspace/shared").ContextTextsView }>("actspace.host.context-texts"), "harness-engineer");
    return hub.view(agentId ?? "main");
  };
  registry.register(contextSource({ texts }));
  registry.register(historySource({ edits: () => edits().catch(() => undefined) }));
  const contextTexts = requireTextsService(ctx, textsServiceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), "harness-engineer");
  if (!ctx.effect) throw new Error("Context text registration requires effect.");
  for (const entry of TEXTS) ctx.effect(() => contextTexts.register(entry));
  const getText: import("@actspace/shared").ContextTextGetter = (id, variables) => contextTexts.get(id, variables);
  const service = new HarnessEvolution({
    getText,
    dataRoot: host.dataRoot,
    application: () => application,
    edits,
    evaluation: () => getService(ctx, HARNESS_EVALUATION_SERVICE),
    sources: () => registry.list(),
    // 名册不一定比本插件先挂载，每次用到时才取；取不到就不筛。
    agents: { exists: async (agentId) => { const roster = getService(ctx, ROSTER); return roster === undefined ? true : (await roster.get(agentId)) !== null; }, nameOf: async (agentId) => (await getService(ctx, ROSTER)?.get(agentId))?.name },
    contextSnapshot: agentId => texts(agentId)?.snapshot(),
    onError: (error) => { getService(ctx, HARNESS_ENGINEER_DIAGNOSTIC_VIEW)?.onHarnessDiagnostic?.(error); },
  });
  provideService(ctx, HARNESS_EVOLUTION_SERVICE, service);
  const methods = optionalService(ctx,methodKey<MethodRegistry>(METHODS));
  if(methods) ctx.effect?.(()=>registerEvolutionMethods(methods,service),"host.methods");
  provideService(ctx, HARNESS_INPUT_SOURCES_SERVICE, registry);
  ctx.effect?.(() => () => service.dispose(), "harness.evolution");
  return service.open();
}
