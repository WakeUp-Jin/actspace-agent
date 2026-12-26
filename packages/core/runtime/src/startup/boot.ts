import { createHash } from "node:crypto";
import type { PermissionMode, RuntimeHostDescriptor, RuntimeBootManifest, RuntimeStateView, RuntimeDiagnosticsSnapshot, RuntimeShutdownResult } from "@actspace/shared/runtime-v2";
import type { AgentLoopLiveEvent } from "@actspace/agent-loop";
import { PromptExtensionRegistry, SPACE_INSTRUCTION_ID, emptyRuntimePromptSource, withSpaceInstructions, type PromptHostPort, type RuntimePromptSource } from "@actspace/prompt";
import { DiagnosticsCollector } from "../projection/diagnostics.js";
import type { RendererAllowlist } from "../projection/tool-dto.js";
import type { DiagnosticInput } from "../projection/diagnostics.js";
import { sandboxStatusDiagnostic } from "./sandbox-status.js";
import { SESSION_CODEC_HOST_PORT_ID } from "@actspace/session-journal";
import { customLoaderRowId, hostCatalogIds, hostTransportPatches, loadBuiltinToolCodec, toolTransportPatches } from "../profiles/composition.js";
import { PLUGIN_CATALOG, handExcludedToolNames, harnessEntriesMissingHostCapabilities, harnessEntriesOffByDefault } from "../plugin-catalog.js";
import { agentFormFor } from "../main-agent-form.js";
import { CONTEXT_TEXTS_HOST_PORT_ID, createContextTextsHostPort } from "@actspace/context-texts";
import { HAND_HOST_PORT_ID, type HandHostPort } from "@actspace/hand-service";
import type { EventCodec } from "@actspace/session-journal";
import type { ToolPreparedEnvironment } from "@actspace/tool-runtime";
import { LLM_SERVICE } from "@actspace/llm-service";
import type { ResolvedComposition } from "@actspace/composition";
import { discoverPluginCodecs, getService, provideService, serviceKey, type CodecModuleLoader, type CordisContext, type ServiceKey } from "@actspace/cordis-adapter";
import { cleanupFailedStartup, inspectCordisAdmission, StartupCleanupError } from "@actspace/cordis-adapter";
import type { CordisAdmissionReport, CordisRootHandle } from "@actspace/cordis-adapter";
import { bootDshCordis, createDshBootCandidate } from "@actspace/boot";
import type { CordisTransportPatch } from "@actspace/cordis-adapter";
import { RuntimeProfileConflictError } from "./errors.js";
import { RuntimeShutdownFailure } from "./errors.js";
import { createRuntimeHostServices, type RuntimeHostServices } from "./host-services.js";
import { SESSION_RUNTIME_HOST_PORT_ID, type RuntimeSessionHostPort } from "../session/session-plugin.js";
import { AGENT_RUNTIME_SERVICE, RUNTIME_CORDIS_HOST_PORT, SESSION_RUNTIME_SERVICE } from "../service-keys.js";
import { AGENT_RUNTIME_HOST_PORT_ID, type AgentRuntimeHostPort } from "../harness/agent-host-port.js";
import type { AgentRuntimeService } from "../harness/agent-runtime-plugin.js";
import { HEADLESS_HOST_PORT_ID } from "@actspace/headless";
import { SUBSCRIPTION_HOST_PORT } from "@actspace/subscription";
import { CONNECTIONS } from "@actspace/connections/service-keys";
import { HOST_APPLICATION_SERVICE, type HostApprovalBroker } from "@actspace/agent-host";
import { SPACE_SERVICE, spaceInstructionsPath } from "@actspace/space";
import { BACKGROUND_TASK_HOST_SERVICE, createBackgroundTaskHost } from "@actspace/background-tasks";
import { createNodeSandboxHostPort, SANDBOX_HOST_PORT_ID } from "@actspace/sandbox";
import { EMPTY_MODELS_HOST_PORT, MODELS_HOST_PORT_ID, WORKTREE_HOST_PORT_ID, type HostWorktreePort } from "@actspace/shared";
import { HarnessStats, harnessStatsEnabled } from "@actspace/harness-stats";
import { RuntimeStateController } from "./runtime-state.js";
import { settleWithinDeadline } from "./shutdown.js";
import { observeSessionTitles } from "./session-title.js";

import { createContextHost } from "../harness/context-host.js";
import { runtimeInstallation } from "../harness/plugin-paths.js";
import { createPluginEditsPort } from "../harness/plugin-edits-host.js";
import { PluginEditRoots } from "@actspace/plugin-manager";

let runtimeClaimed = false;

export type BootRuntimeOptions = {
  /** Trusted Host-only hook; absent in production defaults. Never supplied by renderer input. */
  readonly host: RuntimeHostDescriptor;
  readonly dataRoot: string;
  readonly toolEnvironment: Omit<ToolPreparedEnvironment, "journal">;
  readonly promptSource?: RuntimePromptSource | ((workspaceRoot: string) => Promise<RuntimePromptSource>);
  readonly composition?: ResolvedComposition;
  readonly pluginCodecLoader?: CodecModuleLoader;
  readonly disposePlugins?: () => Promise<void>;
  readonly disposeCordis?: () => Promise<void>;
  readonly gracefulShutdownMs?: number;
  readonly finalShutdownMs?: number;
  readonly onLiveEvent?: (event: AgentLoopLiveEvent) => void;
  readonly cordis?: { readonly admission: CordisAdmissionReport; readonly createRoot?: () => Promise<CordisRootHandle>; readonly configPath?: string };
  readonly rendererAllowlist?: RendererAllowlist;
  /** Host-owned facts normalized before the Cordis config tree is mounted. */
  readonly hostServices?: RuntimeHostServices;
  /** Boot this Harness selection instead of the built-in one; the data root must hold no selection history. */
  readonly pinnedHarness?: import("../harness/agent-host-port.js").PinnedHarness;
  /** The launcher's choice (`@actspace/boot` `prepareLaunch`). Ignored with `pinnedHarness`. */
  readonly launch?: import("../harness/agent-host-port.js").LaunchSelection;
  /**
   * The Host side of the launcher's selection (`loadHostSelection`): Host rows it replaces load from its artifacts,
   * which boot verifies again first. Absent: every Host row is the built-in one.
   */
  readonly hostSelection?: import("../profiles/composition.js").HostSelection;
  /**
   * Session plugin Entry ids the Host switched off; they join `disabledHarnessEntries` even when their Host capabilities are present.
   * Absent: the Host has no plugin switches and every plugin that is off by default stays off.
   */
  readonly disabledPlugins?: readonly string[];
  /**
   * Host catalog ids to leave unmounted, on top of the composition's own switches (the seed's `todo-projection`, `side-chat`, ...).
   * Composition patches do not reach these rows: they are not entries of the Host composition.
   */
  readonly disabledHostEntries?: readonly string[];
  /** Serve this Host's tools to connected desktops as a hand (`hand.*`); absent: no hand service (desktop Host). */
  readonly hand?: { readonly permissionCeiling: PermissionMode; readonly disconnectGraceMs?: number };
  /** Plugin settings by plugin Entry id, over the manifest's `config` defaults (e.g. the external subagents' permission settings). */
  readonly pluginConfig?: Readonly<Record<string, Readonly<Record<string, import("@actspace/shared/runtime-v2").RuntimeJsonValue>>>>;
  /** Record Harness runtime stats under `<dataRoot>/harness/stats` (default true). Ephemeral runs pass false so they leave no stats behind. */
  readonly harnessStats?: boolean;
  /** An ephemeral run: built-in Agents are not written to `agents/` and the local entrance does not listen (no `run/` directory). Default false. */
  readonly ephemeral?: boolean;
};

export type BootedRuntimeProfile = {
  readonly context: CordisContext;
  readonly root: CordisRootHandle;
  readonly manifest: RuntimeBootManifest;
  readonly getState: () => RuntimeStateView;
  readonly getDiagnostics: () => RuntimeDiagnosticsSnapshot;
  readonly recordDiagnostic: (input: DiagnosticInput) => void;
  readonly requestRestart: (reason: string, source: string, candidateDigest?: string) => void;
  readonly shutdown: () => Promise<RuntimeShutdownResult>;
};

export async function bootProfileRuntime(options: BootRuntimeOptions): Promise<BootedRuntimeProfile> {
  if (runtimeClaimed) throw new RuntimeProfileConflictError();
  runtimeClaimed = true;
  try {
    return await bootClaimedRuntime(options);
  } catch (error) {
    if (!(error instanceof StartupCleanupError)) runtimeClaimed = false;
    throw error;
  }
}

async function bootClaimedRuntime(options: BootRuntimeOptions): Promise<BootedRuntimeProfile> {
  if (options.cordis?.configPath !== undefined) return bootDshClaimedRuntime(options);
  throw new Error("Runtime boot requires an explicit Cordis configPath.");
}

/**
 * Final DSH-native boot path. Bootstrap only prepares Host ports and mounts
 * the checked-in Host tree; scheduling is a Context service and execution
 * services are published by isolated Harness Behaviors.
 */
async function bootDshClaimedRuntime(options: BootRuntimeOptions): Promise<BootedRuntimeProfile> {
  const state = new RuntimeStateController();
  const composition = options.composition;
  if (composition === undefined) throw new Error("Runtime boot requires an explicit Profile composition.");
  // A caller can reuse its capability descriptor for a restart; the resource owner belongs to this boot only.
  let runtimeContext: CordisContext | undefined;
  const hostServices = createRuntimeHostServices({
    isSessionActive: id => getService(runtimeContext, SESSION_RUNTIME_SERVICE)?.isSessionActive(id) ?? false,
    descriptor: options.hostServices?.descriptor ?? options.host,
    dataRoot: options.hostServices?.dataRoot ?? options.dataRoot,
    workspaceRoot: options.hostServices?.workspaceRoot ?? options.toolEnvironment.workspaceRoot,
    toolEnvironment: options.hostServices ? { hostCapabilities: options.hostServices.capabilityCeiling, capabilitySet: options.hostServices.capabilitySet } : options.toolEnvironment,
    services: options.hostServices?.services,
  });
  const cordisAdmission = options.cordis?.admission ?? await inspectCordisAdmission();
  const enabledPluginIds = new Set(composition.entries.filter(entry => entry.enabled && entry.state !== "skipped").map(entry => entry.pluginId));
  const pluginCodecs: readonly EventCodec[] = await discoverPluginCodecs(composition.manifests.filter(manifest => enabledPluginIds.has(manifest.pluginId) || (manifest.source.kind === "builtin" && manifest.pluginId === "actspace.context")), (specifier, manifest) =>
    manifest.source.kind === "builtin" ? loadBuiltinToolCodec(specifier, manifest) : (options.pluginCodecLoader ?? missingCodecLoader)(specifier, manifest));
  const pluginVersions = new Map(composition.entries.filter((entry) => entry.enabled && entry.state !== "skipped").map((entry) => [entry.pluginId, entry.pluginVersion]));
  const configRevision = createHash("sha256").update(JSON.stringify(composition.config)).digest("hex");
  const diagnostics = new DiagnosticsCollector({ runtimeInstanceId: state.runtimeInstanceId });
  const published = <T>(ctx: CordisContext, key: ServiceKey<T>): T => {
    const value = getService(ctx, key);
    if (value === undefined) throw new Error(`DSH Cordis config did not publish ${key.id}.`);
    return value;
  };
  // External subscriptions keep their credentials in a Host secrets store. A Host without one (no `actspace.host.subscription`
  // port) does not load the subscription group; the sources inject `im.subscription`, so they stay off with it.
  const subscriptionsUnavailable = hostServices.services[SUBSCRIPTION_HOST_PORT.id] === undefined;
  const disabledHostEntries = [...new Set([...(options.disabledHostEntries ?? []), ...(!hostServices.services["actspace.host.methods"] ? ["workspace", "connections"] : []), ...(subscriptionsUnavailable ? subscriptionGroupEntries() : [])])];
  if (subscriptionsUnavailable) diagnostics.record({ severity: "info", source: "boot", code: "SUBSCRIPTION_UNAVAILABLE", message: "External subscriptions are off on this Host: it provides no secrets store (actspace.host.subscription), so the subscription and source plugins were not loaded." });
  const knownHostEntries = hostCatalogIds();
  for (const id of disabledHostEntries) if (!knownHostEntries.includes(id)) throw new Error(`disabledHostEntries names "${id}", which is not a Host entry. Host entries: ${knownHostEntries.join(", ")}.`);
  const disabledHarnessEntries = [...toolTransportPatches(composition).filter(row => row.disabled).map(row => row.id), ...harnessEntriesMissingHostCapabilities(options.host.capabilityCeiling), ...(options.disabledPlugins ?? harnessEntriesOffByDefault())];
  // The main Agent form follows the entries this start loads: a switched-off member would otherwise make the main Agent fail to activate.
  const agentForm = agentFormFor(disabledHarnessEntries);
  const runtimeHost = Object.freeze({
    dataRoot: options.dataRoot,
    workspaceRoot: options.toolEnvironment.workspaceRoot,
    ...(hostServices.services[WORKTREE_HOST_PORT_ID] ? { worktrees: hostServices.services[WORKTREE_HOST_PORT_ID] as HostWorktreePort } : {}),
    runtimeId: state.runtimeInstanceId,
    profileId: composition.profileId,
    manifestDigest: composition.digest,
    plugins: [...pluginVersions].map(([id, version]) => ({ id, version })),
    agentForm,
    rendererAllowlist: options.rendererAllowlist,
    ...(options.ephemeral === true ? { ephemeral: true } : {}),
  } satisfies RuntimeSessionHostPort);
  const originalPromptPort = hostServices.services["actspace.host.prompt"] ?? Object.freeze({
    workspaceRoot: options.toolEnvironment.workspaceRoot,
    resolveSource: async (workspaceRoot: string) => typeof options.promptSource === "function" ? options.promptSource(workspaceRoot) : options.promptSource ?? emptyRuntimePromptSource(),
  });
  const hostPromptPort = originalPromptPort as PromptHostPort;
  // A session in a Space also follows that Space's AGENTS.md. The coordinator and the user edit that file directly, so the
  // Space service reads it again (one bounded read) before each Turn's rules are put together, like the other rule files.
  const withSpaceRule = async (source: RuntimePromptSource, sessionId: string | undefined): Promise<RuntimePromptSource> => {
    const spaces = sessionId === undefined ? undefined : getService(runtimeContext, SPACE_SERVICE);
    const spaceId = sessionId === undefined ? undefined : spaces?.sessionContext(sessionId)?.spaceId;
    if (!spaces || sessionId === undefined || spaceId === undefined) return source;
    try {
      await spaces.syncInstructions(spaceId);
    } catch (error) {
      // Same as a project rule file that exists but cannot be read: the Turn fails and says which file.
      return Object.freeze({ ...source, warnings: Object.freeze([...source.warnings, `${SPACE_INSTRUCTION_ID}: ${error instanceof Error ? error.message : String(error)}`]) });
    }
    const info = spaces.sessionContext(sessionId);
    return withSpaceInstructions(source, info && { path: info.instructionsPath ?? spaceInstructionsPath(options.dataRoot, info.spaceId), content: info.instructions });
  };
  const { resolveSource, resolveUserSource } = hostPromptPort;
  const promptPort = Object.freeze({
    ...hostPromptPort,
    extensions: hostPromptPort.extensions ?? new PromptExtensionRegistry(),
    ...(resolveSource ? { resolveSource: async (workspaceRoot: string, sessionId?: string) => withSpaceRule(await resolveSource(workspaceRoot, sessionId), sessionId) } : {}),
    ...(resolveUserSource ? { resolveUserSource: async (sessionId?: string) => withSpaceRule(await resolveUserSource(sessionId), sessionId) } : {}),
  } satisfies PromptHostPort);
  // Host-owned recorder: it outlives every Harness mount, so switching versions keeps its counts. ACTSPACE_HARNESS_STATS=0 creates nothing.
  const harnessStats = options.harnessStats !== false && harnessStatsEnabled() ? new HarnessStats({ dataRoot: options.dataRoot }) : undefined;
  // Directories the plugin edit flow opens to the Agent; each Harness generation copies them into its file access checks.
  const pluginEditRoots = new PluginEditRoots();
  const toolEnvironment = options.host.hostKind === "host" && options.toolEnvironment.approvalBroker
    ? {
      ...options.toolEnvironment,
      sessionGrantCapability: options.toolEnvironment.sessionGrantCapability ?? true,
      // An extension cannot nominate itself as an issuer of reusable grants.
      trustedGrantAudiences: options.toolEnvironment.trustedGrantAudiences ?? new Set([
        "actspace.filesystem-read\u0000filesystem-read\u00001",
        "actspace.filesystem-search\u0000filesystem-search\u00001",
        "actspace.filesystem-write\u0000filesystem-write\u00001",
        "actspace.document\u0000document-read\u00001",
        "actspace.shell-tools\u0000bash\u00001",
      ]),
    } : options.toolEnvironment;
  const providedHostServices = Object.freeze({
    ...hostServices.services,
    "actspace.host.subagents": createSubagentHost(() => {
      const runtime = getService(runtimeContext, AGENT_RUNTIME_SERVICE);
      if (!runtime) throw new Error("Agent runtime is not ready");
      return runtime.subagents;
    }),
    [BACKGROUND_TASK_HOST_SERVICE]: createBackgroundTaskHost(() => {
      const runtime = getService(runtimeContext, AGENT_RUNTIME_SERVICE);
      if (!runtime) throw new Error("Agent runtime is not ready");
      return runtime.backgroundTasks;
    }),
    "actspace.host.prompt": promptPort,
    // One hub per Host start: the Host row and each Harness copy of `context-texts` take their own table from it.
    [CONTEXT_TEXTS_HOST_PORT_ID]: createContextTextsHostPort(),
    [SESSION_CODEC_HOST_PORT_ID]: pluginCodecs,
    [SESSION_RUNTIME_HOST_PORT_ID]: runtimeHost,
    [HEADLESS_HOST_PORT_ID]: hostServices.services[HEADLESS_HOST_PORT_ID] ?? Object.freeze({ enabled: false }),
    // Without a bundled nono only the macOS Seatbelt backend can probe available; Bash otherwise goes to approval.
    [SANDBOX_HOST_PORT_ID]: hostServices.services[SANDBOX_HOST_PORT_ID] ?? createNodeSandboxHostPort({ dataRoot: options.dataRoot }),
    // Hosts without a model list still publish the port, so subagent tools see an empty list rather than a missing service.
    [MODELS_HOST_PORT_ID]: hostServices.services[MODELS_HOST_PORT_ID] ?? EMPTY_MODELS_HOST_PORT,
    ...(options.hand === undefined ? {} : {
      [HAND_HOST_PORT_ID]: Object.freeze({
        workspaceRoot: options.toolEnvironment.workspaceRoot,
        toolEnvironment,
        permissionCeiling: options.hand.permissionCeiling,
        excludedTools: handExcludedToolNames(),
        ...(options.hand.disconnectGraceMs === undefined ? {} : { disconnectGraceMs: options.hand.disconnectGraceMs }),
      } satisfies HandHostPort),
    }),
    [AGENT_RUNTIME_HOST_PORT_ID]: Object.freeze({
      installation: runtimeInstallation(),
      disabledHarnessEntries,
      ...(options.pluginConfig ? { harnessEntryConfig: options.pluginConfig } : {}),
      ...(harnessStats ? { observeHarnessMount: harnessStats.observeMount } : {}),
      ...(options.pinnedHarness ? { pinnedHarness: options.pinnedHarness } : options.launch ? { launch: options.launch } : {}),
      ...(options.pinnedHarness ? {} : {
        pluginEditRoots,
        pluginEdits: createPluginEditsPort(pluginEditRoots, () => {
          const runtime = getService(runtimeContext, AGENT_RUNTIME_SERVICE);
          if (!runtime) throw new Error("Agent runtime is not ready");
          return runtime.pluginEdits();
        }),
      }),
      onHarnessDiagnostic: (error: unknown) => diagnostics.record({ severity: "error", source: "boot", code: "HARNESS_RECOVERY_BLOCKED", message: error instanceof Error ? error.message : String(error) }),
      onSandboxStatus: (status: import("@actspace/sandbox").SandboxStatus | undefined) => diagnostics.record(sandboxStatusDiagnostic(status)),
      host: options.host,
      agentForm,
      toolEnvironment,
      contextDisclosure: createContextHost(() => getService(runtimeContext, SESSION_RUNTIME_SERVICE), options.toolEnvironment),
      workspaceRoot: options.toolEnvironment.workspaceRoot,
      compositionDigest: composition.digest,
      hostCapabilityDigest: configRevision,
      plugins: runtimeHost.plugins,
      ...((hostServices.services["actspace.host.chat-settings"] as { readonly compactionTriggerRatio?: () => number } | undefined)?.compactionTriggerRatio
        ? { chatCompactionTriggerRatio: (hostServices.services["actspace.host.chat-settings"] as { readonly compactionTriggerRatio: () => number }).compactionTriggerRatio }
        : {}),
      onLiveEvent: options.onLiveEvent,
    } satisfies AgentRuntimeHostPort),
  });
  let root: CordisRootHandle | undefined;
  let context: CordisContext | undefined;
  try {
    const boot = await bootDshCordis({
      configPath: options.cordis!.configPath!,
      composition,
      transportPatches: (() => {
        const selected = hostTransportPatches(composition, options.hostSelection);
        // A copy that replaces a Host row this start switches off waits with the selection: it loads on a Host where the row is on.
        const dropped = new Set(disabledHostEntries.map(customLoaderRowId));
        const patches = selected.flatMap((patch): CordisTransportPatch[] => {
          if (!("insert" in patch)) return [patch];
          const kept = patch.insert.filter(row => !dropped.has(row.id));
          for (const row of patch.insert) if (dropped.has(row.id)) diagnostics.record({ severity: "warning", source: "boot", code: "HOST_REPLACEMENT_WAITING", message: `The replacement for a Host entry that is off on this Host (${row.id.replace(/^custom-/, "")}) was not loaded; it applies on a Host that turns the entry on.` });
          return kept.length === 0 ? [] : [{ ...patch, insert: kept }];
        });
        const off = new Set(patches.flatMap(patch => "id" in patch && patch.disabled === true ? [patch.id] : []));
        return [...patches, ...disabledHostEntries.filter(id => !off.has(id)).map(id => ({ id, disabled: true as const }))];
      })(),
      artifacts: options.hostSelection?.artifacts ?? [],
      createRoot: options.cordis?.createRoot,

      requiredServices: ["actspace.runtime", "session.journal", "session.runtime", "llm.service", "core.agent", "agent.registry", "agent.service", "agent.runtime"],
      prepare: (prepared) => {
        runtimeContext = prepared;
        provideService(prepared, RUNTIME_CORDIS_HOST_PORT, Object.freeze({
          hostKind: options.host.hostKind,
          descriptor: hostServices.descriptor,
          services: providedHostServices,
        }));
      },
    });
    root = boot.root;
    context = boot.context;
    published(context, SESSION_RUNTIME_SERVICE);
    published(context, LLM_SERVICE);
    const agentRuntime = published(context, AGENT_RUNTIME_SERVICE);
    // Space recovery (unread letters, interrupted runs) needs `agent.runtime`, so it starts here after the mount, not inside the plugin.
    // A service must finish both recovery passes before it can accept requests.
    if (options.host.hostKind === "host") {
      const application = getService(context, HOST_APPLICATION_SERVICE);
      const broker = getService(context, serviceKey<HostApprovalBroker>("host.approval"));
      if (application) await getService(context, CONNECTIONS)?.calls.recoverApprovals(record => {
        const write = () => application.applyMemberApproval(record);
        return broker ? broker.applyRecorded(record.receipt.sessionId, record.decision, write) : write();
      });
      await getService(context, SPACE_SERVICE)?.start();
      await agentRuntime.recoverSessions();
    } else startSpaceRecovery(getService(context, SPACE_SERVICE), (error) => diagnostics.record({ severity: "warning", source: "boot", code: "SPACE_START_FAILED", message: `Space recovery failed: ${error instanceof Error ? error.message : String(error)}` }));
    const candidate = await createDshBootCandidate({ host: options.host, composition, cordisAdmission, root, discoveredCodecs: pluginCodecs });
    for (const item of candidate.diagnostics) diagnostics.record({ severity: item.severity, source: "boot", code: item.code, message: item.message, ...(item.provenance.pluginId === undefined ? {} : { pluginId: item.provenance.pluginId }), details: isRecord(item.details) ? item.details : { value: item.details } });
    state.ready();
    return createBootedProfile({ state, manifest: candidate.manifest, diagnostics, context, root, agentRuntime, candidate, options: { ...options, hostServices }, harnessStats });
  } catch (error) {
    await cleanupFailedStartup(error, [
      () => context && getService(context, AGENT_RUNTIME_SERVICE)?.dispose(),
      () => context && getService(context, SESSION_RUNTIME_SERVICE)?.closeAll(),
      () => root?.dispose(),
      () => hostServices.dispose(),
      () => options.disposeCordis?.(),
      () => options.disposePlugins?.(),
      () => harnessStats?.dispose(),
    ]);
    throw error;
  }
}

function startSpaceRecovery(space: { start(): Promise<void> } | undefined, onError: (error: unknown) => void): void {
  if (space === undefined) return;
  try {
    void space.start().catch(onError);
  } catch (error) {
    onError(error);
  }
}

async function missingCodecLoader(specifier: string): Promise<never> { throw new Error(`No trusted Codec loader is configured for ${specifier}.`); }
function createBootedProfile(input: {
  readonly state: RuntimeStateController;
  readonly manifest: RuntimeBootManifest;
  readonly diagnostics: DiagnosticsCollector;
  readonly context: CordisContext;
  readonly root: CordisRootHandle;
  readonly agentRuntime: AgentRuntimeService;
  readonly candidate: Awaited<ReturnType<typeof createDshBootCandidate>>;
  readonly options: BootRuntimeOptions;
  readonly harnessStats?: HarnessStats;
}): BootedRuntimeProfile {
  const stopTitles = input.options.host.hostKind === "host" && getService(input.context, HOST_APPLICATION_SERVICE)
    ? observeSessionTitles(input.context, input.agentRuntime.contextTextsForSession) : undefined;
  let shutdownPromise: Promise<RuntimeShutdownResult> | undefined;
  let cleanupPromise: Promise<void> | undefined;
  const cleanup = (): Promise<void> => {
    if (cleanupPromise) return cleanupPromise;
    const attempt = (async () => {
      const failures: unknown[] = [];
      // Cordis releases sibling effects concurrently. Drain execution and seal
      // Sessions while their storage provider is still available, then dispose
      // the tree. Plugin effects remain the fallback for partial boot failures.
      for (const dispose of [
        () => stopTitles?.(),
        () => input.agentRuntime.dispose(),
        () => getService(input.context, SESSION_RUNTIME_SERVICE)?.closeAll(),
        () => input.candidate.disposeCandidate(),
        () => input.options.hostServices?.dispose(),
        () => input.options.disposeCordis?.(),
        () => input.options.disposePlugins?.(),
        // Last: every Harness has stopped, so the final counts are in.
        () => input.harnessStats?.dispose(),
      ]) {
        try { await dispose(); } catch (error) { failures.push(error); }
      }
      if (failures.length) throw new AggregateError(failures, "Runtime resource cleanup failed.");
    })().catch(error => {
      if (cleanupPromise === attempt) cleanupPromise = undefined;
      throw error;
    });
    cleanupPromise = attempt;
    return attempt;
  };
  const shutdown = (): Promise<RuntimeShutdownResult> => {
    if (shutdownPromise !== undefined) return shutdownPromise;
    const attempt = shutdownBootedProfile(input, cleanup).catch((error: unknown) => {
      if (shutdownPromise === attempt) shutdownPromise = undefined;
      throw error;
    });
    shutdownPromise = attempt;
    return attempt;
  };
  return Object.freeze({
    context: input.context,
    root: input.root,
    manifest: input.manifest,
    getState: () => input.state.view(),
    getDiagnostics: () => input.diagnostics.snapshot(),
    recordDiagnostic: (diagnostic: DiagnosticInput) => input.diagnostics.record(diagnostic),
    requestRestart: (reason: string, source: string, candidateDigest?: string) => input.state.requestRestart(reason, source, candidateDigest),
    shutdown,
  });
}

async function shutdownBootedProfile(input: {
  readonly state: RuntimeStateController;
  readonly diagnostics: DiagnosticsCollector;
  readonly agentRuntime: AgentRuntimeService;
  readonly candidate: Awaited<ReturnType<typeof createDshBootCandidate>>;
  readonly options: BootRuntimeOptions;
}, cleanupResources: () => Promise<void>): Promise<RuntimeShutdownResult> {
  input.state.quiesce();
  input.agentRuntime.runs.quiesce();
  // A timeout stops waiting, not disposal. Retries observe the same ongoing cleanup.
  const cleanup = cleanupResources();
  const graceful = await settleWithinDeadline(cleanup, input.options.gracefulShutdownMs ?? 30_000);
  let final = graceful;
  if (graceful.kind === "timeout") {
    input.diagnostics.record({ severity: "warning", source: "host", code: "SHUTDOWN_GRACEFUL_TIMEOUT", message: `Graceful shutdown exceeded ${graceful.timeoutMs} ms; cooperative cancellation was repeated.` });
    input.agentRuntime.runs.quiesce();
    final = await settleWithinDeadline(cleanup, input.options.finalShutdownMs ?? 5_000);
  }
  const blockers: string[] = [];
  if (final.kind === "failed") blockers.push(final.error instanceof Error ? final.error.message : String(final.error));
  if (final.kind === "timeout") blockers.push(`Shutdown exceeded ${input.options.gracefulShutdownMs ?? 30_000} ms plus ${final.timeoutMs} ms final cancellation window.`);
  if (blockers.length > 0) {
    input.diagnostics.record({ severity: "fatal", source: "host", code: "SHUTDOWN_INCOMPLETE", message: blockers[0] ?? "Shutdown incomplete." });
    throw new RuntimeShutdownFailure(blockers);
  }
  input.state.disposed();
  runtimeClaimed = false;
  return Object.freeze({ disposed: true, blockers: Object.freeze([]), diagnostics: input.diagnostics.snapshot() });
}

export function resetRuntimeProcessGuardForTest(): void { runtimeClaimed = false; }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The Harness-facing subagent port; calls reach the Host's SubagentManager once the runtime is up. */
function createSubagentHost(manager: () => import("@actspace/subagent").SubagentHostPort): import("@actspace/subagent").SubagentHostPort {
  const port: import("@actspace/subagent").SubagentHostPort = {
    spawn: input => manager().spawn(input),
    spawnFork: input => manager().spawnFork(input),
    spawnExternal: (backend, input) => manager().spawnExternal(backend, input),
    sendMessage: input => manager().sendMessage(input),
    listModels: input => manager().listModels(input),
  };
  return Object.freeze(port);
}

/** Host rows of the external-subscription group: the module and every source plugin that injects `im.subscription`. */
function subscriptionGroupEntries(): readonly string[] {
  return PLUGIN_CATALOG.filter(item => item.directory === "im" && item.loaders.includes("host")).map(item => item.id);
}
