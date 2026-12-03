import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { StartupSelection } from "@actspace/boot";
import { resolveHarnessPatch } from "@actspace/composition";
import { contextBundleNames, loadArtifact, type SelectionDescription } from "@actspace/harness-control";
import { actspaceDocsRoot } from "@actspace/official-skills";
import { PluginEdits, type PluginEditApproval, type PluginEditRoots, type PluginEditsEvaluation, type PluginEditsOptions, type PluginEditsPort } from "@actspace/plugin-manager";
import { harnessRevisionKey, homePath, type HarnessEvaluationVersion } from "@actspace/shared";
import { isHarnessToolPlugin as isToolPlugin, PLUGIN_CATALOG, type PluginCatalogEntry } from "../plugin-catalog.js";
import type { AgentRuntimeService } from "./agent-runtime-plugin.js";
import { pluginSourcesRoot, pluginTypesRoot } from "./plugin-paths.js";

/** Built-in entry ids by side, from the catalog's `loaders` (`llm-service` is on both). */
export function builtinEntriesOf(catalog: readonly PluginCatalogEntry[] = PLUGIN_CATALOG): PluginEditsOptions["builtinEntries"] {
  return {
    harness: catalog.filter(entry => entry.loaders.includes("harness")).map(entry => entry.id),
    host: catalog.filter(entry => entry.loaders.includes("host")).map(entry => entry.id),
  };
}

/**
 * The entry sets that decide when a change takes effect (design V1-02 §6.2): the kernel is every Harness entry that is
 * not a tool plugin; a context source is an entry that provides `context.source.<名>`.
 */
export function effectiveTimingOf(catalog: readonly PluginCatalogEntry[] = PLUGIN_CATALOG): PluginEditsOptions["timing"] {
  const harness = catalog.filter(entry => entry.loaders.includes("harness"));
  const isTool = (entry: PluginCatalogEntry): boolean => isToolPlugin(entry);
  return {
    kernelEntries: new Set(harness.filter(entry => !isTool(entry)).map(entry => entry.id)),
    contextSourceEntries: new Set(harness.filter(entry => entry.manifest.contributions.services.some(service => service.startsWith("context.source."))).map(entry => entry.id)),
    selfEntries: new Set(["plugin-manager"]),
  };
}

export type CreatePluginEditsOptions = {
  readonly approve: PluginEditApproval;
  readonly writableRoots?: PluginEditsOptions["writableRoots"];
  readonly readableFiles?: PluginEditsOptions["readableFiles"];
  readonly inspection?: PluginEditsOptions["inspection"];
  /** Whether a Session is a Harness engineer's run: its edits are passive. */
  readonly triggerOf?: PluginEditsOptions["triggerOf"];
  /** Resolves the Host registry at the point an edit needs a preview. */
  readonly contextTexts?: PluginEditsOptions["contextTexts"];
  /** The `harness.evaluation` service of the running Host, when it is mounted; without it a passive edit is "未评估". */
  readonly evaluationService?: PluginEditsEvaluation["service"];
  /** Errors of background work (evaluations, queued approvals). */
  readonly onError?: (error: unknown) => void;
};

/**
 * The two selection files an evaluation compares (V2-02 §5): what `main` runs now, and `candidate` over the built-in Harness,
 * both as the `SelectionDescription` JSON the command line's `--harness` takes. The candidate becomes revision `current + 1`.
 */
export async function writeEvaluationVersions(runtime: AgentRuntimeService, input: { readonly editName: string; readonly candidate: StartupSelection }): Promise<{ current: HarnessEvaluationVersion; candidate: HarnessEvaluationVersion }> {
  const inputs = runtime.harnessInputs;
  if (inputs === undefined) throw new Error("这次运行的 Harness 固定在一个选择上，没有可评估的候选。");
  const running = runtime.harnesses.inspect("main").current;
  if (running === undefined) throw new Error("没有运行中的 Harness，不能评估。");
  const builtin = await inputs.builtin();
  const patch = input.candidate.harnessPatch;
  const custom = await Promise.all(Object.values(input.candidate.bundles).map(id => loadArtifact(inputs.artifactRoot, id)));
  const all = [...builtin.artifacts.values(), ...custom];
  const composition = patch && patch.operations.length > 0 ? resolveHarnessPatch(builtin.composition, patch, all) : builtin.composition;
  // A mounted Harness holds only the artifacts of its active entries (`prepareMount`), and a pinned run compares the file against what it mounted:
  // an entry that is off or skipped (a default-off plugin, a missing Host capability, a disabled plugin) keeps its place in `composition` but not its artifact.
  const activePlugins = new Set(composition.entries.filter(entry => entry.enabled && entry.state !== "skipped").map(entry => entry.pluginId));
  const candidate: SelectionDescription = {
    hostContractDigest: running.description.hostContractDigest, composition,
    artifactIds: all.filter(artifact => (patch && contextBundleNames(patch).some(name => artifact.manifest.plugin.pluginId === `custom.${name}`)) || (activePlugins.has(artifact.manifest.plugin.pluginId) && composition.entries.some(entry => entry.artifactId === artifact.artifactId))).map(artifact => artifact.artifactId).sort(),
    sharedServices: [...builtin.sharedServices],
  };
  const dir = homePath(inputs.dataRoot, "harnessEvolutionEval", input.editName);
  await mkdir(dir, { recursive: true });
  const write = async (name: string, description: SelectionDescription) => { const file = join(dir, name); await writeFile(file, `${JSON.stringify(description, null, 2)}\n`); return file; };
  return {
    current: { key: harnessRevisionKey(running.harnessId, running.revision), selectionFile: await write("current.selection.json", running.description), artifactRoot: inputs.artifactRoot },
    candidate: { key: harnessRevisionKey(running.harnessId, running.revision + 1), selectionFile: await write("candidate.selection.json", candidate), artifactRoot: inputs.artifactRoot },
  };
}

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
      running: () => harnesses.running(),
      applyInPlace: (selection, context) => harnesses.applyInPlace(selection, context),
      users: () => harnesses.users(),
      onIdle: (work, deferred) => harnesses.onIdle(work, deferred),
      startup: () => harnesses.startupReport(),
    },
    approve: options.approve,
    deliverNotices: () => runtime.deliverRestartNotices(),
    ...(options.writableRoots ? { writableRoots: options.writableRoots } : {}),
    ...(options.readableFiles ? { readableFiles: options.readableFiles } : {}),
    ...(options.inspection ? { inspection: options.inspection } : {}),
    ...(options.triggerOf ? { triggerOf: options.triggerOf } : {}),
    ...(options.onError ? { onError: options.onError } : {}),
    ...(options.contextTexts ? { contextTexts: options.contextTexts } : {}),
    ...(options.evaluationService ? { evaluation: { service: options.evaluationService, versions: input => writeEvaluationVersions(runtime, input) } satisfies PluginEditsEvaluation } : {}),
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
    submit: async (input, context) => (await edits()).submit(input.name, input.summary, context, { ...(input.reason !== undefined ? { reason: input.reason } : {}), ...(input.evidence !== undefined ? { evidence: input.evidence } : {}), ...(input.replay !== undefined ? { replay: input.replay } : {}) }),
    discard: async input => (await edits()).discard(input.name, input.reason),
  } satisfies PluginEditsPort);
}

/**
 * `harness_inspect` without a running Host: the repository at the approved commit and `approved.json`, read straight from
 * disk. The desktop's plugin page uses it when no level of the Host started, so the user still sees the bundles and why
 * the start failed. `running` and the startup report are empty, so every bundle reads as "本次未加载".
 */
export function createOfflinePluginInspector(options: { readonly dataRoot: string; readonly customDisabled?: boolean; readonly appVersion?: string }): Pick<PluginEdits, "inspect"> {
  const unavailable = async (): Promise<never> => { throw new Error("Host 没有启动，不能应用修改。"); };
  const edits = new PluginEdits({
    dataRoot: options.dataRoot,
    artifactRoot: "",
    sharedModules: [],
    typesRoot: pluginTypesRoot(),
    builtin: { sourcesRoot: pluginSourcesRoot(), builtinManifests: new Map(PLUGIN_CATALOG.map(entry => [entry.id, entry.manifest])) },
    base: unavailable,
    builtinEntries: builtinEntriesOf(),
    compatibility: {} as PluginEditsOptions["compatibility"],
    timing: effectiveTimingOf(),
    harness: { running: () => undefined, applyInPlace: unavailable, users: () => 0, onIdle: () => { throw new Error("Host 没有启动，不能等待空闲。"); } },
    approve: async () => ({ approved: false, reason: "Host 没有启动" }),
    inspection: { appVersion: options.appVersion ?? "unknown", docsRoot: actspaceDocsRoot, ...(options.customDisabled ? { customDisabled: true } : {}) },
  });
  return { inspect: input => edits.inspect(input) };
}
