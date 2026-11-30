import type { RuntimeHostDescriptor } from "@actspace/shared/runtime-v2";
import type { AgentLoopLiveEvent } from "@actspace/agent-loop";
import type { ToolPreparedEnvironment } from "@actspace/tool-runtime";
import type { AgentForm } from "@actspace/agent";

export const AGENT_RUNTIME_HOST_PORT_ID = "actspace.host.agent" as const;

/**
 * A Harness selection the Host boots instead of the built-in one, without its own selection history (an evaluation
 * candidate's data root is fresh and thrown away). `executionDigest`, when given, must match the mounted Harness;
 * it includes the Host contract, so it only matches selections prepared for this same kind of Host.
 */
export type PinnedHarness = { readonly description: import("@actspace/harness-control").SelectionDescription; readonly executionDigest?: string };
export class PinnedHarnessError extends Error {
  readonly code = "HARNESS_SELECTION_INVALID";
  constructor(message: string, options?: ErrorOptions) { super(message, options); this.name = "PinnedHarnessError"; }
}

/**
 * The launcher's choice as the Host hands it to the Harness: `skip` lists bundles that did not rebuild after an app
 * upgrade, and `refreshed` says the launcher already ran `refreshSelection`, so the Harness does not run it again.
 */
export type LaunchSelection = import("@actspace/boot").LaunchChoice & {
  readonly skip?: readonly { readonly bundle: string; readonly message: string }[];
  readonly refreshed?: true;
  /** The shared modules the launcher already worked out for this start (hashing them reads every file once). */
  readonly sharedModules?: readonly import("@actspace/cordis-adapter").SharedArtifactModule[];
  /** The Harness repository's home the launcher used; the plugin edit flow works there. Default `defaultHarnessHome()`. */
  readonly harnessHome?: string;
  /** The settings switch that starts the built-in Harness only was on for this start. */
  readonly customDisabled?: boolean;
};

/**
 * Where the running app keeps what the Harness builds from. The Host fills it in (`runtimeInstallation()`, from where
 * the runtime package is installed) and hands it over here, so plugin code, which may run as a copy from an artifact
 * directory, never locates itself.
 */
export type RuntimeInstallation = {
  /** The runtime package's version: the app version built-in plugins ship with. */
  readonly version: string;
  /** The built default Harness (`dist/default-harness/`, `scripts/build-default-harness.mjs`). */
  readonly defaultHarnessRoot: string;
  /** Copies of the built-in plugins' sources (T1.12, `scripts/generate-plugin-sources.mjs`). */
  readonly pluginSourcesRoot: string;
  /** Declarations custom plugins are type-checked against (T1.13, `scripts/generate-plugin-types.mjs`). */
  readonly pluginTypesRoot: string;
  /**
   * Resolves `specifier` the way the package `from` that imports it would. The Runtime depends on every catalogued
   * package, so it tries itself first; a package only some plugin depends on resolves from that plugin's directory
   * (reached through its `/manifest` export, which every catalogued package has).
   */
  readonly resolveModule: (specifier: string, from: string) => string;
};

export type AgentRuntimeHostPort = {
  /** The plugin edit flow for each generation's plugin-manager entry (`createPluginEditsPort`). Absent: no plugin editing on this Host. */
  readonly pluginEdits?: import("@actspace/plugin-manager").PluginEditsPort;
  /** The directories the Host's plugin edit flow opens to the Agent; the same list `pluginEdits.roots` hands to each generation. */
  readonly pluginEditRoots?: import("@actspace/plugin-manager").PluginEditRoots;
  readonly contextDisclosure?: import("@actspace/context-disclosure").DisclosureHost;
  readonly authorizeHarness?: import("@actspace/harness-control").HarnessAuthorizer;
  readonly onHarnessDiagnostic?: (error: unknown) => void;
  /** Host-owned Harness statistics; absent when ACTSPACE_HARNESS_STATS=0. */
  readonly observeHarnessMount?: import("@actspace/boot").HarnessMountObservationFactory;
  /** The main Harness's tool sandbox once it has mounted; undefined when the sandbox plugin is absent. */
  readonly onSandboxStatus?: (status: import("@actspace/sandbox/types").SandboxStatus | undefined) => void;
  readonly disabledHarnessEntries?: readonly string[];
  /** Settings of default Harness entries, merged over each manifest's `config`. */
  readonly harnessEntryConfig?: Readonly<Record<string, Readonly<Record<string, import("@actspace/shared/runtime-v2").RuntimeJsonValue>>>>;
  readonly pinnedHarness?: PinnedHarness;
  /** The launcher's choice for this startup (design 14 §4); `main` is the built-in Harness plus its bundles. Absent with `pinnedHarness`. */
  readonly launch?: LaunchSelection;
  readonly host: RuntimeHostDescriptor;
  /** Where the app keeps the built default Harness, plugin sources and types, and how it resolves shared modules. */
  readonly installation: RuntimeInstallation;
  /** The main Agent form the Host composed from its plugin catalog (`main-agent-form.ts`); the Harness binds its members. */
  readonly agentForm: AgentForm;
  readonly toolEnvironment: Omit<ToolPreparedEnvironment, "journal">;
  readonly workspaceRoot: string;
  readonly compositionDigest: string;
  readonly hostCapabilityDigest: string;
  readonly plugins: readonly { readonly id: string; readonly version: string }[];
  readonly chatCompactionTriggerRatio?: () => number;
  readonly onLiveEvent?: (event: AgentLoopLiveEvent) => void;
};
