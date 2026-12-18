import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { RuntimeLiveEvent } from "@actspace/shared/runtime-v2";
import { CliApprovalBroker } from "./approval";
import { environmentLlmPort, environmentModel, environmentModelPort } from "./environment-model";
import { NodeArtifactStore, NodeLlmAdapter, modelConfig, createHostModelRoutes, createHostModelConnectionPort, createHostEvaluationCredentialsPort } from "@actspace/agent-host/node-ports";
import { loadRuntimeModule } from "./loader";
import { currentModelHostPort, homePath, MODELS_HOST_PORT_ID, MODEL_CONNECTION_HOST_PORT_ID, EVALUATION_CREDENTIALS_HOST_PORT_ID } from "@actspace/shared";
import type { RuntimePermissionMode } from "./types";

/** The CLI runs from `apps/cli/dist/runtime-v2`; a repo checkout keeps the fetched nono under `<repo>/dist/sandbox-components`. */
export const CLI_REPO_ROOT = join(__dirname, "../../../..");


type BootCliOptions = {
  /** A check runs in a temporary Host but reads the same global rules and Skills as the submitting Host. */
  readonly userPromptSource?: import("@actspace/runtime").RuntimePromptSource;
  readonly settings: import("@actspace/agent-host").ServiceSettings; readonly onForceCleanup?: (cleanup: () => void) => void; readonly kind: "cli-run"; readonly workspace: string; readonly dataRoot: string; readonly persistentArtifacts?: boolean; readonly permissionMode: RuntimePermissionMode; readonly permissionModeExplicit?: boolean; readonly sandboxInherited?: boolean; readonly approveAll?: boolean; readonly pinnedHarness?: import("@actspace/runtime").PinnedHarness; readonly mock: boolean; readonly model?: string; readonly headlessInput?: string; readonly headlessSessionId?: string; readonly env?: NodeJS.ProcessEnv; readonly onLiveEvent?: (event: Omit<RuntimeLiveEvent, "schemaVersion" | "runtimeInstanceId" | "liveSeq" | "throughJournalSeq">) => void; readonly onHeadlessSession?: (sessionId: string, abort: () => boolean) => void };

function reportSkippedBundle(name: string) {
  const label = /^[A-Za-z0-9._-]{1,256}$/.test(name) ? " " + name : "";
  process.stderr.write("Skipped plugin bundle" + label + " during startup.\n");
}

export async function bootCli(options: BootCliOptions) {
  const runtime = await loadRuntimeModule();
  if (options.pinnedHarness) return bootCliAttempt(options, runtime);
  return runtime.launchApprovedReadOnly({ dataRoot: options.dataRoot, boot: attempt => bootCliAttempt(options, runtime, attempt), onSkip: reportSkippedBundle });
}

async function bootCliAttempt(options: BootCliOptions, runtime: Awaited<ReturnType<typeof loadRuntimeModule>>, attempt?: import("@actspace/runtime").LaunchAttempt) {
  if (options.approveAll && !options.sandboxInherited) throw new Error("--approve-all requires --sandbox-inherited");
  const { settings } = options;
  const model = options.model ?? modelConfig(settings.current).defaultModel;
  if (!options.mock && !model) throw new Error("No model configured. Run actspace-agent model add --key-stdin.");
  const stored = createHostModelConnectionPort(settings);
  const configured = model && await stored.resolveModel?.(model);
  const temporary = !configured && options.model
    ? environmentModel(options.model, options.env ?? process.env, settings.current.models.connections)
    : undefined;
  if (!options.mock && !configured && !temporary)
    throw new Error("Model unavailable or missing key. Run actspace-agent model add --key-stdin.");
  const host = { hostKind: options.kind, capabilityCeiling: ["filesystem.read", "filesystem.write", "network", "approval", "credential", "process"] as const, runtimeContract: "actspace.runtime.v2" as const, invocationId: randomUUID(), workspaceRef: options.workspace };
  // The trusted CLI assembly is now a checked-in cordis.yml tree. External
  // plugin admission remains an explicit future surface; the default run does
  // not silently read the retired runtime-v2/plugins.json file.
  const composition = runtime.createProfileComposition(runtime.RUNTIME_PROFILE_IDS.headless, host);
  const toolModule = await import("@actspace/agent-host/node-ports");
  const artifacts = options.persistentArtifacts === false ? await NodeArtifactStore.ephemeral() : new NodeArtifactStore(options.dataRoot);
  const disposeResources = onceAsync(async () => { await artifacts.dispose(); });
  let shutdown: (() => Promise<unknown>) | undefined;
  try {
    const readArtifact = artifacts.readForSession.bind(artifacts);
    const llm = temporary && !options.mock ? environmentLlmPort(temporary, readArtifact)
      : Object.freeze({
        credentials: { resolve: async () => ({}) },
        routes: Object.freeze(options.mock
          ? [{ routeId: "default", providerId: "mock", credentialRef: "mock", defaults: {}, modelPattern: "*", adapter: new NodeLlmAdapter({ mock: true, model, provider: { providerId: "mock", route: "openai-completions", baseUrl: "http://127.0.0.1" }, readArtifact }) }]
          : createHostModelRoutes(settings, { readArtifact })),
      });
    const sandbox = { windowsSandboxPath: toolModule.resolveNodeHostWindowsSandboxPath(process.env, CLI_REPO_ROOT, __dirname), nonoPath: toolModule.resolveNodeHostNonoPath(process.env, CLI_REPO_ROOT), sandboxInherited: options.sandboxInherited === true, dataRoot: options.dataRoot };
    const approval = new CliApprovalBroker(options.approveAll === true);
    const capabilities = host.capabilityCeiling;
    const capabilitySet = Object.freeze({
      ids: Object.freeze([...capabilities]),
      has: (capabilityId: string) => capabilities.includes(capabilityId as (typeof capabilities)[number]),
      get: <T>(capabilityId: string): T => {
        throw new Error(`CLI capability ${capabilityId} is unavailable.`);
      },
    });
    const hostServices = runtime.createRuntimeHostServices({
      descriptor: host,
      dataRoot: options.dataRoot,
      workspaceRoot: options.workspace,
      toolEnvironment: { hostCapabilities: new Set(capabilities), capabilitySet },
      services: Object.freeze({
        "host.approval": approval,
        "host.artifacts": artifacts,
        [MODELS_HOST_PORT_ID]: currentModelHostPort(model),
        [MODEL_CONNECTION_HOST_PORT_ID]: temporary ? environmentModelPort(temporary, stored) : stored,
        [EVALUATION_CREDENTIALS_HOST_PORT_ID]: createHostEvaluationCredentialsPort(settings),
        [runtime.LLM_HOST_PORT_ID]: llm,
        ...(options.mock ? { ...toolModule.createUnavailableToolHostServices(), ...toolModule.createNodeSandboxHostServices(sandbox) } : toolModule.createNodeToolHostServices({ ...sandbox, settings, python: toolModule.resolveNodeHostPython(process.env, CLI_REPO_ROOT, options.dataRoot), onShellProcesses: (control) => options.onForceCleanup?.(control.forceTerminate), workspaceRoot: options.workspace, tmpRoot: homePath(options.dataRoot, "tmp"), model: model ?? "default", readArtifact: (sessionId, artifactId) => artifacts.readForSession(sessionId, artifactId), resolveArtifact: (sessionId, artifactId) => artifacts.resolveForSession(sessionId, artifactId) })),
        [runtime.PROMPT_HOST_PORT_ID]: Object.freeze({
          workspaceRoot: options.workspace, disabledSkillIds: () => settings.current.skills.disabled,
          resolveUserSource: async () => options.userPromptSource ?? runtime.prepareUserPromptSource(options.dataRoot),
          resolveSource: (workspaceRoot: string) => runtime.prepareRuntimePromptSource({ dataRoot: options.dataRoot, workspaceRoot }),
        }),
        [runtime.HEADLESS_HOST_PORT_ID]: options.headlessInput === undefined
          ? Object.freeze({ enabled: false })
          : Object.freeze({ enabled: true, content: options.headlessInput, persistent: options.persistentArtifacts !== false, workspaceRoot: options.workspace, sessionId: options.headlessSessionId, title: titleFromInput(options.headlessInput), model, onSessionCreated: options.onHeadlessSession, appExit: (_code: number) => undefined }),
      }),
    });
    const profile = await runtime.bootProfileRuntime({
      host, dataRoot: options.dataRoot,
      hostServices,
      harnessStats: options.persistentArtifacts !== false,
      ephemeral: options.persistentArtifacts === false,
      toolEnvironment: { workspaceRoot: options.workspace, permissionMode: options.permissionMode, permissionModeExplicit: options.permissionModeExplicit, hostCapabilities: new Set(capabilities), capabilitySet, approvalBroker: approval, createArtifact: (input) => artifacts.create(input), resolveArtifact: (sessionId, artifactId) => artifacts.resolveForSession(sessionId, artifactId) },
      composition,
      ...(options.pinnedHarness ? { pinnedHarness: options.pinnedHarness } : attempt),
      onLiveEvent: (event) => {
        if (event.kind === "assistant-delta" || event.kind === "reasoning-delta" || event.kind === "run-state") options.onLiveEvent?.({ ...event });
      },
      cordis: { configPath: runtime.runtimeCordisConfigPath(), admission: await runtime.inspectCordisAdmission() },
      disposePlugins: disposeResources,
    });
    shutdown = () => profile.shutdown();
    const { getService, HARNESS_CONTROL_SERVICE } = runtime;
    const control = getService(profile.context, HARNESS_CONTROL_SERVICE);
    for (const skipped of control?.startupReport()?.skipped ?? []) reportSkippedBundle(skipped.bundle);
    return Object.freeze({ profile, approval, artifacts });
  } catch (error) {
    await runtime.cleanupFailedStartup(error, [shutdown ?? disposeResources]);
    throw error;
  }
}

function titleFromInput(value: string): string {
  const normalized = value.trim().replace(/\s+/g, " ");
  return normalized.length <= 48 ? normalized : `${normalized.slice(0, 47)}...`;
}

function onceAsync(dispose: () => Promise<void>): () => Promise<void> {
  let promise: Promise<void> | undefined;
  return () => {
    if (promise !== undefined) return promise;
    const attempt = dispose().catch((error: unknown) => {
      if (promise === attempt) promise = undefined;
      throw error;
    });
    promise = attempt;
    return attempt;
  };
}
