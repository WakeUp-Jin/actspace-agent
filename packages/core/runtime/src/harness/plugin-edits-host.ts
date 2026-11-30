import type { HarnessControl } from "@actspace/harness-control";
import { getService } from "@actspace/cordis-adapter";
import { TOOL_RUNTIME_SERVICE } from "@actspace/tool-runtime";
import { actspaceDocsRoot } from "@actspace/official-skills";
import { defaultHarnessHome, PluginEdits, type PluginEditApproval, type PluginEditRoots, type PluginEditsOptions, type PluginEditsPort } from "@actspace/plugin-manager";
import { isHarnessToolPlugin as isToolPlugin, PLUGIN_CATALOG, type PluginCatalogEntry } from "../plugin-catalog.js";
import type { AgentRuntimeService } from "./agent-runtime-plugin.js";
import { pluginSourcesRoot, pluginTypesRoot } from "./plugin-paths.js";

/** The plugin edit flow's own entry: changing it waits for the next message. */
const SELF_ENTRIES = ["plugin-manager"];

/** Built-in entry ids by side, from the catalog's `loaders` (`llm-service` is on both). */
export function builtinEntriesOf(catalog: readonly PluginCatalogEntry[] = PLUGIN_CATALOG): PluginEditsOptions["builtinEntries"] {
  return {
    harness: catalog.filter(entry => entry.loaders.includes("harness")).map(entry => entry.id),
    host: catalog.filter(entry => entry.loaders.includes("host")).map(entry => entry.id),
  };
}

/**
 * The entry sets that decide when a change takes effect (design 13 §6.2): the kernel is every Harness entry that is
 * not a tool plugin; a context source is an entry that provides `context.source.<名>`.
 */
export function effectiveTimingOf(catalog: readonly PluginCatalogEntry[] = PLUGIN_CATALOG): PluginEditsOptions["timing"] {
  const harness = catalog.filter(entry => entry.loaders.includes("harness"));
  const isTool = (entry: PluginCatalogEntry): boolean => isToolPlugin(entry);
  return {
    kernelEntries: new Set(harness.filter(entry => !isTool(entry)).map(entry => entry.id)),
    contextSourceEntries: new Set(harness.filter(entry => entry.manifest.contributions.services.some(service => service.startsWith("context.source."))).map(entry => entry.id)),
    selfEntries: new Set(SELF_ENTRIES),
  };
}

/**
 * The definition digests the current `main` generation's tool registry has accepted. A short lease on the generation reads
 * them; a failure to lease or read answers "none" (the edit then finds a definition drift only when it applies).
 */
async function runningToolDigests(harnesses: HarnessControl): Promise<ReadonlyMap<string, string>> {
  let lease: Awaited<ReturnType<HarnessControl["acquire"]>> | undefined;
  try {
    lease = await harnesses.acquire("main");
    return getService(lease.context, TOOL_RUNTIME_SERVICE)?.registry.definitionDigests() ?? new Map();
  } catch {
    return new Map();
  } finally {
    await lease?.release().catch(() => undefined);
  }
}

export type CreatePluginEditsOptions = {
  /** Harness home; default `defaultHarnessHome()`. */
  readonly home?: string;
  readonly approve: PluginEditApproval;
  readonly writableRoots?: PluginEditsOptions["writableRoots"];
  readonly readableFiles?: PluginEditsOptions["readableFiles"];
  readonly inspection?: PluginEditsOptions["inspection"];
};

/**
 * The plugin edit flow (`PluginEdits`) on the running Harness: copies come from `plugin-sources/`, types from
 * `plugin-types/`, the base is the built-in mount `main` was made from, and applying goes through `HarnessControl`.
 * Call `open()` on the result before use. Throws for a pinned run (it has nothing to edit).
 */
export function createPluginEdits(runtime: AgentRuntimeService, options: CreatePluginEditsOptions): PluginEdits {
  const inputs = runtime.harnessInputs;
  if (inputs === undefined) throw new Error("Plugin edits need the launcher's Harness; this run is pinned to a fixed Harness selection.");
  const harnesses = runtime.harnesses;
  return new PluginEdits({
    home: options.home ?? defaultHarnessHome(),
    dataRoot: inputs.dataRoot,
    artifactRoot: inputs.artifactRoot,
    sharedModules: inputs.sharedModules,
    typesRoot: pluginTypesRoot(),
    builtin: { sourcesRoot: pluginSourcesRoot(), builtinManifests: new Map(PLUGIN_CATALOG.map(entry => [entry.id, entry.manifest])) },
    base: async () => { const request = await inputs.builtin(); return { composition: request.composition, artifacts: [...request.artifacts.values()] }; },
    builtinEntries: builtinEntriesOf(),
    compatibility: inputs.compatibility,
    timing: effectiveTimingOf(),
    harness: {
      running: () => harnesses.inspect("main").current?.description.composition,
      applyInPlace: (selection, context) => harnesses.applyInPlace(selection, context),
      applySwap: (selection, context) => harnesses.applySwap(selection, context),
      startup: () => harnesses.startupReport(),
      toolDigests: () => runningToolDigests(harnesses),
    },
    approve: options.approve,
    ...(options.writableRoots ? { writableRoots: options.writableRoots } : {}),
    ...(options.readableFiles ? { readableFiles: options.readableFiles } : {}),
    ...(options.inspection ? { inspection: options.inspection } : {}),
  });
}

/**
 * The `actspace.host.agent` `pluginEdits` port: each tool call goes to the Host's one `PluginEdits` (`edits()`, opened
 * on first use); `roots` is the list it opens to the Agent, which every Harness generation follows.
 */
export function createPluginEditsPort(roots: PluginEditRoots, edits: () => Promise<PluginEdits>): PluginEditsPort {
  return Object.freeze({
    roots,
    inspect: async input => (await edits()).inspect(input),
    start: async (input, context) => (await edits()).start({ ...input, sessionId: context.sessionId }),
    submit: async (input, context) => (await edits()).submit(input.name, input.summary, context),
    discard: async input => (await edits()).discard(input.name, input.reason),
  } satisfies PluginEditsPort);
}

/**
 * `harness_inspect` without a running Host: the repository at the approved commit and `approved.json`, read straight from
 * disk. The desktop's plugin page uses it when no level of the Host started, so the user still sees the bundles and why
 * the start failed. `running` and the startup report are empty, so every bundle reads as "本次未加载".
 */
export function createOfflinePluginInspector(options: { readonly dataRoot: string; readonly home?: string; readonly customDisabled?: boolean; readonly appVersion?: string }): Pick<PluginEdits, "inspect"> {
  const unavailable = async (): Promise<never> => { throw new Error("Host 没有启动，不能应用修改。"); };
  const edits = new PluginEdits({
    home: options.home ?? defaultHarnessHome(),
    dataRoot: options.dataRoot,
    artifactRoot: "",
    sharedModules: [],
    typesRoot: pluginTypesRoot(),
    builtin: { sourcesRoot: pluginSourcesRoot(), builtinManifests: new Map(PLUGIN_CATALOG.map(entry => [entry.id, entry.manifest])) },
    base: unavailable,
    builtinEntries: builtinEntriesOf(),
    compatibility: {} as PluginEditsOptions["compatibility"],
    timing: effectiveTimingOf(),
    harness: { running: () => undefined, applyInPlace: unavailable, applySwap: unavailable },
    approve: async () => ({ approved: false, reason: "Host 没有启动" }),
    inspection: { appVersion: options.appVersion ?? "unknown", docsRoot: actspaceDocsRoot, ...(options.customDisabled ? { customDisabled: true } : {}) },
  });
  return { inspect: input => edits.inspect(input) };
}
