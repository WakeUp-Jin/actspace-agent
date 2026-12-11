import { randomUUID } from "node:crypto";
import { loadRuntimeModule } from "./loader";
import { profileService } from "./profile-service";
import type { HostConfig } from "@actspace/agent-host";
import { SPACE_REMOTE_HOST_PORT_ID } from "@actspace/tool-space-remote";
import { HostModelRouter, createNodeToolHostServices, resolveNodeHostNonoPath, resolveNodeHostPython, createHostModelConnectionPort } from "@actspace/agent-host/node-ports";
import { CLI_REPO_ROOT } from "./host-adapter";
import { currentModelHostPort, homePath, MODELS_HOST_PORT_ID, MODEL_CONNECTION_HOST_PORT_ID } from "@actspace/shared";
const dynamicImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<typeof import("@actspace/agent-host")>;

export async function startRemoteHost(config: HostConfig, options: { mock?: boolean; forceExit?: () => void; modelWriter?: import("@actspace/agent-host").HostModelWriter } = {}) {
  const [runtime, hostModule] = await Promise.all([loadRuntimeModule(), dynamicImport("@actspace/agent-host")]);
  return hostModule.bootstrapHost(config, {
    forceExit: options.forceExit,
    ...(options.modelWriter ? { modelWriter: options.modelWriter } : {}),
    log: message => { process.stderr.write(`${message}\n`); },
    bootRuntime: async ({ artifacts, approvals, readArtifact, resolveArtifact, onLiveEvent, desk, hostArtifacts }) => {
      const capabilities = ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const;
      const workspaceRoot = config.workspaces[0].path;
      const host = { hostKind: "host" as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: randomUUID(), workspaceRef: workspaceRoot, capabilityCeiling: capabilities };
      const capabilitySet = { ids: capabilities, has: (id: string) => (capabilities as readonly string[]).includes(id), get: <T>(id: string): T => { throw new Error(`Unavailable capability ${id}`); } };
      // No model configured: this Host is a hand. No router, no model adapters, no route; asking for a model fails with a clear message.
      const routes = config.providers.length === 0 ? [] : [{ routeId: "default", providerId: "host", modelPattern: "*", credentialRef: "host-router", defaults: {}, adapter: new HostModelRouter(config, { mock: options.mock, readArtifact }) }];
      const credentials = { resolve: async () => ({}) };
      // One start per launcher level (design V1-03 §4): each attempt gets its own Host services, like a fresh process.
      const bootLevel = async (attempt: import("@actspace/runtime").LaunchAttempt) => {
        const hostServices = runtime.createRuntimeHostServices({ descriptor: host, dataRoot: config.dataRoot, workspaceRoot, toolEnvironment: { hostCapabilities: new Set(capabilities), capabilitySet }, services: {
          "actspace.host.remote": {}, "host.approval": approvals, "host.artifacts": artifacts,
          // 服务器上的 Space 成员工具（`space-remote`）经它向电脑要结果、给工作区文件做快照、取每轮的 Space 上下文。
          [SPACE_REMOTE_HOST_PORT_ID]: hostModule.createSpaceRemoteHostPort({ desk, artifacts: hostArtifacts }),
          [MODELS_HOST_PORT_ID]: currentModelHostPort(config.defaultModel),
          [MODEL_CONNECTION_HOST_PORT_ID]: createHostModelConnectionPort(config),
          [runtime.LLM_HOST_PORT_ID]: { credentials, routes },
          [runtime.HEADLESS_HOST_PORT_ID]: { enabled: false },
          [runtime.PROMPT_HOST_PORT_ID]: { workspaceRoot, resolveUserSource: () => runtime.prepareUserPromptSource(config.dataRoot), resolveSource: (root: string) => runtime.prepareRuntimePromptSource({ dataRoot: config.dataRoot, workspaceRoot: root }) },
          ...createNodeToolHostServices({ nonoPath: resolveNodeHostNonoPath(process.env, CLI_REPO_ROOT), dataRoot: config.dataRoot, python: resolveNodeHostPython(process.env, CLI_REPO_ROOT, config.dataRoot), workspaceRoot, tmpRoot: homePath(config.dataRoot, "tmp"), model: config.defaultModel, readArtifact, resolveArtifact }),
        } });
        return runtime.bootProfileRuntime({ host, dataRoot: config.dataRoot, hostServices, gracefulShutdownMs: 10000, finalShutdownMs: 4000,
          // The seed (design agent-core-seed-and-hand.md 5): what a freshly installed server loads; the config's `plugins` adds or removes built-in entries.
          disabledPlugins: runtime.seedDisabledPlugins(config.plugins), disabledHostEntries: runtime.SEED_DISABLED_HOST_ENTRIES,
          hand: { permissionCeiling: config.hand?.permissionCeiling ?? "default" },
          composition: runtime.createProfileComposition(runtime.RUNTIME_PROFILE_IDS.host, host),
          toolEnvironment: { workspaceRoot, permissionMode: "default", hostCapabilities: new Set(capabilities), capabilitySet, approvalBroker: approvals, createArtifact: input => artifacts.create(input), resolveArtifact },
          cordis: { configPath: runtime.runtimeCordisConfigPath(), admission: await runtime.inspectCordisAdmission() },
          onLiveEvent,
          launch: attempt.launch, ...(attempt.hostSelection ? { hostSelection: attempt.hostSelection } : {}),
        });
      };
      const log = (message: string) => { process.stderr.write(`${message}\n`); };
      const launched = await runtime.launchWithFallback({
        dataRoot: config.dataRoot, customDisabled: config.customPluginsDisabled === true, boot: bootLevel,
        started: booted => runtime.deliverRestartNotices(booted),
        onError: error => log(`Harness startup bookkeeping failed: ${error instanceof Error ? error.message : String(error)}`),
      });
      for (const fallback of launched.fallbacks) log(`Harness commit ${fallback.commit} did not start${fallback.failure.pluginId ? ` (${fallback.failure.pluginId})` : ""}: ${fallback.failure.message}`);
      if (launched.level !== "builtin") log(`Harness started at level ${launched.level}${launched.commit ? ` (${launched.commit.slice(0, 12)})` : ""}.`);
      const profile = launched.value;
      try {
        const application = profileService(profile, "host.application");
        if (!application) throw new Error("Host application plugin unavailable");
        const agentRuntime = profileService(profile, "agent.runtime");
        if (!agentRuntime) throw new Error("Agent runtime unavailable");
        const hand = profileService(profile, "hand.service");
        const roster = profileService(profile, "space.roster");
        return {
          application,
          ...(hand ? { hand } : {}),
          ...(roster ? {
            agents: {
              // 和名册的 assertCanOwnSession 同一条规则：只有全局 Agent 能新建会话。
              refuseNewSession: async (agentId: string) => {
                const agent = await roster.get(agentId);
                if (!agent) return `Agent ${agentId} is not in this Host's roster or was deleted.`;
                if (agent.scope !== "global") return `Agent ${agentId} is a local Agent; promote it to the global roster before creating sessions for it.`;
                return null;
              },
            },
          } : {}),
          beginDrain: () => agentRuntime.runs.service.beginDrain(),
          waitForOwnedRuns: () => agentRuntime.runs.service.waitForOwnedRuns(),
          backgroundTask: async sessionId => agentRuntime.backgroundTasks.hasRunning(sessionId),
          activeSubagents: () => agentRuntime.subagents.activeCount,
          recovery: () => agentRuntime.harnesses.inspect(),
          subscribeTasks: listener => {
            const remove = profile.context.on?.("agent/tasks-updated", listener);
            return typeof remove === "function" ? remove as () => void : () => {};
          },
          shutdown: () => profile.shutdown(),
        };
      } catch (error) {
        try { await profile.shutdown(); }
        catch (cleanupError) { throw new AggregateError([error, cleanupError], "Host Runtime assembly failed"); }
        throw error;
      }
    },
  });
}
