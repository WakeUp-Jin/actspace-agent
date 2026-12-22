import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { loadRuntimeModule, loadRecoveryModule } from "./loader";
import { profileService } from "./profile-service";
import type { HostConfig } from "@actspace/agent-host";
import { CLI_VERSION } from "../version";
import { recoveryCatalog } from "./recovery-catalog";
import { COMPUTER_USE_RENDERER_ID, isComputerUseToolPreview, DEFAULT_SPEECH_SETTINGS, sessionAgentOwner, homePath, MODELS_HOST_PORT_ID, MODEL_CONNECTION_HOST_PORT_ID, EVALUATION_CREDENTIALS_HOST_PORT_ID } from "@actspace/shared";
const dynamicImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<typeof import("@actspace/agent-host")>;

/** Bundled service and development CLI share a fixed resource under their respective roots. */
export function computerUseHelperPath(cliDirectory: string, platform = process.platform) {
  if (platform !== "darwin") return undefined;
  const root = join(cliDirectory, "../../../..");
  const deployed = cliDirectory === join(root, "app", "service", "dist", "runtime-v2");
  return join(root, deployed ? "app" : "dist", "computer-use", "ActSpaceComputerUse");
}

export async function startRemoteHost(config: HostConfig, options: import("@actspace/agent-host").LaunchOptions & { mock?: boolean } = {}) {
  const hostModule = await dynamicImport("@actspace/agent-host");
  const loaded = new Set<string>();
  const desktop = options.launch === "desktop";
  const helperPath = desktop ? computerUseHelperPath(__dirname) : undefined;
  const enabled = (row: typeof recoveryCatalog[number], store: import("@actspace/agent-host").ServiceSettings) => {
    const configured = row.canDisable ? store.current.tools.plugins?.[row.id] : undefined;
    if (configured !== undefined) return configured;
    if (desktop) return !row.canDisable || row.defaultEnabled;
    if (config.plugins?.enable?.includes(row.id)) return true;
    if (config.plugins?.disable?.includes(row.id)) return false;
    return row.seedEnabled;
  };
  return hostModule.bootstrapHost(config, {
    ...options,
    // The native provider is a launch-time dependency. Host plugin copies must never
    // acquire it through the Harness shared-module registry.
    createComputerUseProvider: helperPath ? async visualCursor => {
      const native = await import("@actspace/computer-use-macos");
      return native.createMacOSComputerUseProvider({ helperPath, visualCursor });
    } : undefined,
    programVersion: CLI_VERSION,
    registerRecovery: async (registry, settings) => {
      const recovery = await loadRecoveryModule();
      const customDisabled = () => config.customPluginsDisabled === true || settings.current.tools.customPluginsDisabled === true;
      return recovery.registerRecoveryBundleMethod(registry, {
        inspector: async () => recovery.createOfflinePluginInspector({ dataRoot: config.dataRoot, customDisabled: customDisabled(), appVersion: CLI_VERSION }),
        customDisabled, customDisabledAtStart: customDisabled(), disabledBundles: () => settings.disabledBundles,
      });
    },
    plugins: settings => recoveryCatalog.map(row => ({
      id: row.id, title: row.title, description: row.description, directory: row.directory, scope: row.scope,
      canDisable: row.canDisable, enabled: enabled(row, settings), loaded: loaded.has(row.id),
    })),
    log: message => { process.stderr.write(`${message}\n`); },
    bootRuntime: async ({ settings, computerUse, ownRuntime, registry, observations, signal, reportProgress, artifacts, approvals, readArtifact, readModelArtifact, resolveArtifact, onLiveEvent, memberFiles, hostArtifacts }) => {
      const runtime = await loadRuntimeModule();
      signal?.throwIfAborted();
      const { SPACE_REMOTE_HOST_PORT_ID } = await import("@actspace/tool-space-remote");
      const { CLI_REPO_ROOT } = await import("./host-adapter");
      const { createHostModelRoutes, createHostModelsPort, createNodeToolHostServices, resolveNodeHostNonoPath, resolveNodeHostWindowsSandboxPath,
        resolveNodeHostPython, createHostModelConnectionPort, createHostEvaluationCredentialsPort } = await import("@actspace/agent-host/node-ports");
      const disabled = new Set(desktop ? [] : runtime.seedDisabledPlugins(config.plugins));
      const disabledHost = new Set(desktop ? ["headless-runner"] : runtime.SEED_DISABLED_HOST_ENTRIES);
      for (const row of recoveryCatalog) {
        if (!row.canDisable) continue;
        if (!desktop && settings.current.tools.plugins?.[row.id] === undefined && !config.plugins?.enable?.includes(row.id) && !config.plugins?.disable?.includes(row.id)) continue;
        for (const loader of row.loaders) {
          const off = loader === "host" ? disabledHost : disabled;
          if (enabled(row, settings)) off.delete(row.id); else off.add(row.id);
        }
      }
      if (!computerUse) disabled.add("computer-use");
      let active: import("@actspace/runtime").BootedRuntimeProfile | undefined;
      // The desktop workspace provides the local browser port. The separate plugin
      // switch still defaults to off and a standalone server gets no browser grant.
      const baseCapabilities = ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const;
      const capabilities = computerUse ? [...baseCapabilities, "browser", "computer-use"] as const : desktop ? [...baseCapabilities, "browser"] as const : baseCapabilities;
      const workspaceRoot = config.workspaces[0].path;
      const host = { hostKind: "host" as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: randomUUID(), workspaceRef: workspaceRoot, capabilityCeiling: capabilities };
      const capabilitySet = { ids: capabilities, has: (id: string) => (capabilities as readonly string[]).includes(id), get: <T>(id: string): T => { throw new Error(`Unavailable capability ${id}`); } };
      const credentials = { resolve: async () => ({}) };
      // One start per launcher level (design V1-03 §4): each attempt gets its own Host services, like a fresh process.
      const bootLevel = async (attempt: import("@actspace/runtime").LaunchAttempt) => {
        signal?.throwIfAborted();
        const routes = createHostModelRoutes(settings, { mock: options.mock, readArtifact: readModelArtifact });
        const hostServices = runtime.createRuntimeHostServices({ descriptor: host, dataRoot: config.dataRoot, workspaceRoot, toolEnvironment: { hostCapabilities: new Set(capabilities), capabilitySet }, services: {
          ...(computerUse ? { "actspace.host.tools.computer-use": computerUse.port } : {}),
          "actspace.host.settings": {
            disabledBundles: () => settings.disabledBundles, setBundleDisabled: settings.setBundleDisabled.bind(settings),
            snapshot: () => settings.snapshot(), update: settings.update.bind(settings), subscribe: settings.subscribe.bind(settings) },
          "actspace.host.methods": registry,
          "actspace.host.subscription": { dataRoot: config.dataRoot, secrets: settings.port("subscription") },
          "actspace.host.workspace": {
            published: config.workspaces,
            roots: { dataRoot: config.dataRoot, workspaceRoot, defaultWorkspaceRoot: workspaceRoot },
            listSessions: () => active ? profileService(active, "host.application")!.listSessions() : Promise.resolve([]),
          },
          "actspace.host.connections": {
            root: config.dataRoot, epoch: observations.epoch, appVersion: CLI_VERSION, settings,
            services: () => active ? { roster: profileService(active, "space.roster"), space: profileService(active, "space.service") } : {},
          },
          "actspace.host.speechSettings": {
            settings: () => settings.current.media.speech ?? DEFAULT_SPEECH_SETTINGS,
            resolveCredential: () => settings.read("speech", "minimax"),
            subscribeSettings: (notify: () => void) => settings.subscribe(event => { if (event.changedNamespaces.includes("media")) notify(); }),
          },
          "actspace.host.remote": {}, "host.approval": approvals, "host.artifacts": hostArtifacts,
          // 服务器上的 Space 成员工具（`space-remote`）经它向电脑要结果、给工作区文件做快照、取每轮的 Space 上下文。
          [SPACE_REMOTE_HOST_PORT_ID]: hostModule.createSpaceRemoteHostPort({ memberFiles, artifacts: hostArtifacts }),
          [MODELS_HOST_PORT_ID]: createHostModelsPort(settings),
          [MODEL_CONNECTION_HOST_PORT_ID]: createHostModelConnectionPort(settings),
          [EVALUATION_CREDENTIALS_HOST_PORT_ID]: createHostEvaluationCredentialsPort(settings),
          [runtime.LLM_HOST_PORT_ID]: { credentials, routes, modelSettings: settings },
          [runtime.HEADLESS_HOST_PORT_ID]: { enabled: false },
          [runtime.PROMPT_HOST_PORT_ID]: {
            workspaceRoot, disabledSkillIds: () => settings.current.skills.disabled,
            resolveUserSource: () => runtime.prepareUserPromptSource(config.dataRoot),
            resolveSource: (root: string) => runtime.prepareRuntimePromptSource({ dataRoot: config.dataRoot, workspaceRoot: root }),
          },
          ...createNodeToolHostServices({ settings, windowsSandboxPath: resolveNodeHostWindowsSandboxPath(process.env, CLI_REPO_ROOT, __dirname), nonoPath: resolveNodeHostNonoPath(process.env, CLI_REPO_ROOT), dataRoot: config.dataRoot, python: resolveNodeHostPython(process.env, CLI_REPO_ROOT, config.dataRoot), workspaceRoot, tmpRoot: homePath(config.dataRoot, "tmp"), readArtifact, resolveArtifact }),
        } });
        return runtime.bootProfileRuntime({ host, dataRoot: config.dataRoot, hostServices, gracefulShutdownMs: 10000, finalShutdownMs: 4000,
          // The seed (design agent-core-seed-and-hand.md 5): what a freshly installed server loads; the config's `plugins` adds or removes built-in entries.
          disabledPlugins: [...disabled], disabledHostEntries: [...disabledHost],
          hand: { permissionCeiling: config.hand?.permissionCeiling ?? "default" },
          composition: runtime.createProfileComposition(runtime.RUNTIME_PROFILE_IDS.host, host),
          rendererAllowlist: new Map([[COMPUTER_USE_RENDERER_ID, { id: COMPUTER_USE_RENDERER_ID, schemaVersion: 1, validate: isComputerUseToolPreview }]]),
          toolEnvironment: { workspaceRoot, reportProgress, runScope: computerUse?.scope, permissionMode: settings.current.general.defaultPermissionMode ?? "default", hostCapabilities: new Set(capabilities), capabilitySet, approvalBroker: approvals, createArtifact: input => artifacts.create(input), resolveArtifact },
          cordis: { configPath: runtime.runtimeCordisConfigPath(), admission: await runtime.inspectCordisAdmission() },
          onLiveEvent,
          launch: attempt.launch, ...(attempt.hostSelection ? { hostSelection: attempt.hostSelection } : {}),
        });
      };
      const log = (message: string) => { process.stderr.write(`${message}\n`); };
      const launched = await runtime.launchWithFallback({
        dataRoot: config.dataRoot, customDisabled: config.customPluginsDisabled === true || settings.current.tools.customPluginsDisabled === true, disabledBundles: settings.disabledBundles, boot: bootLevel,
        started: booted => runtime.deliverRestartNotices(booted),
        onError: () => log("Harness startup bookkeeping failed"),
      });
      if (launched.fallbacks.length) log("Harness startup fell back to an earlier selection.");
      if (launched.level !== "builtin") log("Harness started at level " + launched.level);
      const profile = active = launched.value;
      const shutdown = () => { loaded.clear(); return profile.shutdown(); };
      ownRuntime(shutdown);
      return assemble(profile);

      function assemble(profile: import("@actspace/runtime").BootedRuntimeProfile): import("@actspace/agent-host").HostRuntime {
        const application = profileService(profile, "host.application");
        if (!application) throw new Error("Host application plugin unavailable");
        const agentRuntime = profileService(profile, "agent.runtime");
        if (!agentRuntime) throw new Error("Agent runtime unavailable");
        const hand = profileService(profile, "hand.service");
        const roster = profileService(profile, "space.roster");
        const sessions = profileService(profile, "session.runtime");
        if (!sessions) throw new Error("Session runtime unavailable");
        for (const row of recoveryCatalog) {
          if (row.loaders.some(loader => !(loader === "host" ? disabledHost : disabled).has(row.id))) loaded.add(row.id);
        }
        return {
          application,
          methods: {
            workspace: profileService(profile, "workspace.service"),
            contextHistory: profileService(profile, "stats.read-model"),
            retainSession: id => sessions.addPin(candidate => candidate === id),
            acquireSession: async id => {
              const open = sessions.getOpen(id);
              // 每个带会话的请求都先到这里，只为了知道用哪个 Agent 的 Harness。会话没打开时问摘要：存下的摘要还对得上日志
              // 就不读日志，要打开会话的请求随后自己会把日志整份读一遍。
              const owner = (open ? sessions.snapshot(open) : await sessions.summaryOf(id).catch(error => {
                if (error?.code === "ENOENT") throw new hostModule.HostError("NOT_FOUND", "Session not found");
                throw error;
              })).ownerAgentId;
              return agentRuntime.harnesses.acquire(sessionAgentOwner(owner) ?? "main");
            },
          },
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
          shutdown,
        };
      }
    },
  });
}
