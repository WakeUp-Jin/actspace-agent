import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readApprovedState, type StartupSelection } from "@actspace/boot";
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
  /** Resolves only the inspected Harness's live text view; undefined means it is not loaded. */
  readonly inspectContextTexts?: PluginEditsOptions["inspectContextTexts"];
  /** Per-Agent evolution: where a Session's edits go, and the roster side of growing a new Agent. */
  readonly agents?: PluginEditsOptions["agents"];
  /** The `harness.evaluation` service of the running Host, when it is mounted; without it a passive edit is "未评估". */
  readonly evaluationService?: PluginEditsEvaluation["service"];
  /** Errors of background work (evaluations, queued approvals). */
  readonly onError?: (error: unknown) => void;
};

/**
 * The two selection files an evaluation compares (V2-02 §5): the target Harness baseline, and `candidate` over the built-in Harness,
 * both as the `SelectionDescription` JSON the command line's `--harness` takes. The candidate becomes revision `current + 1`.
 */
export async function writeEvaluationVersions(runtime: AgentRuntimeService, input: { readonly editName: string; readonly candidate: StartupSelection; /** The Agent whose Harness is the baseline; absent: the base. */ readonly agentId?: string }): Promise<{ current: HarnessEvaluationVersion; candidate: HarnessEvaluationVersion }> {
  const inputs = runtime.harnessInputs;
  if (inputs === undefined) throw new Error("这次运行的 Harness 固定在一个选择上，没有可评估的候选。");
  const id = input.agentId ?? "main";
  const { current, history } = runtime.harnesses.inspect(id);
  const hostContractDigest = current?.description.hostContractDigest ?? runtime.harnesses.inspect("main").current?.description.hostContractDigest;
  if (hostContractDigest === undefined) throw new Error("没有运行中的 Harness，不能评估。");
  const builtin = await inputs.builtin(input.agentId);
  const describe = async (selection?: StartupSelection): Promise<SelectionDescription> => {
    const patch = selection?.harnessPatch;
    const custom = await Promise.all(Object.values(selection?.bundles ?? {}).map(artifactId => loadArtifact(inputs.artifactRoot, artifactId)));
    const all = [...builtin.artifacts.values(), ...custom];
    const composition = patch && patch.operations.length > 0 ? resolveHarnessPatch(builtin.composition, patch, all) : builtin.composition;
    // Pinned runs compare only artifacts actually mounted, including enabled context bundles.
    const active = new Set(composition.entries.filter(entry => entry.enabled && entry.state !== "skipped").map(entry => entry.artifactId));
    const contexts = new Set(patch ? contextBundleNames(patch).map(name => "custom." + name) : []);
    return {
      hostContractDigest, composition,
      artifactIds: all.filter(artifact => contexts.has(artifact.manifest.plugin.pluginId) || active.has(artifact.artifactId)).map(artifact => artifact.artifactId).sort(),
      sharedServices: [...builtin.sharedServices],
    };
  };
  const baseline = current?.description ?? await describe((await readApprovedState(inputs.dataRoot, id)).approved);
  const revision = current?.revision ?? history.at(-1)?.revision ?? 0;
  // Approval can change without a new running revision. Cache only the same resolved selection.
  const currentKey = current ? harnessRevisionKey(id, revision) : id + "@approved-" + createHash("sha256").update(JSON.stringify(baseline)).digest("hex");
  const candidate = await describe(input.candidate);
  // Evaluation files are kept per Agent: `harnessEvolutionEval/agents/<agentId>/<edit>/`.
  const root = input.agentId === undefined ? homePath(inputs.dataRoot, "harnessEvolutionEval", input.editName) : homePath(inputs.dataRoot, "harnessEvolutionEval", "agents", input.agentId, input.editName);
  const dir = join(root, createHash("sha256").update(input.candidate.commit).digest("hex"));
  await mkdir(dir, { recursive: true });
  const write = async (name: string, description: SelectionDescription) => { const file = join(dir, name); await writeFile(file, `${JSON.stringify(description, null, 2)}\n`); return file; };
  return {
    current: { key: currentKey, selectionFile: await write("current.selection.json", baseline), artifactRoot: inputs.artifactRoot },
    candidate: { key: harnessRevisionKey(id, revision + 1), selectionFile: await write("candidate.selection.json", candidate), artifactRoot: inputs.artifactRoot },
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
    base: async agentId => { const request = await inputs.builtin(agentId); return { composition: request.composition, artifacts: [...request.artifacts.values()] }; },
    builtinEntries: builtinEntriesOf(),
    compatibility: inputs.compatibility,
    timing: effectiveTimingOf(),
    harness: {
      running: harnessId => harnesses.running(harnessId),
      revision: harnessId => harnesses.inspect(harnessId).current?.revision,
      applyInPlace: (selection, context, harnessId) => harnesses.applyInPlace(selection, context, harnessId),
      users: harnessId => harnesses.users(harnessId),
      onIdle: (work, deferred, harnessId) => harnesses.onIdle(work, deferred, harnessId),
      startup: harnessId => harnesses.startupReport(harnessId),
    },
    approve: options.approve,
    deliverNotices: () => runtime.deliverRestartNotices(),
    ...(options.writableRoots ? { writableRoots: options.writableRoots } : {}),
    ...(options.readableFiles ? { readableFiles: options.readableFiles } : {}),
    ...(options.inspection ? { inspection: options.inspection } : {}),
    ...(options.triggerOf ? { triggerOf: options.triggerOf } : {}),
    ...(options.onError ? { onError: options.onError } : {}),
    ...(options.contextTexts ? { contextTexts: options.contextTexts } : {}),
    ...(options.inspectContextTexts ? { inspectContextTexts: options.inspectContextTexts } : {}),
    ...(options.agents ? { agents: options.agents } : {}),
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
    // Every call carries its Session: the edit flow resolves the Agent from the Session's owner (a coordinator Session is refused there).
    inspect: async (input, context) => (await edits()).inspect(input, { sessionId: context.sessionId }),
    start: async (input, context) => (await edits()).start({ ...input, sessionId: context.sessionId }),
    copy: async (input, context) => (await edits()).copy(input, { sessionId: context.sessionId }),
    submit: async (input, context) => (await edits()).submit(input.name, input.summary, context, { ...(input.reason !== undefined ? { reason: input.reason } : {}), ...(input.evidence !== undefined ? { evidence: input.evidence } : {}), ...(input.replay !== undefined ? { replay: input.replay } : {}) }, { sessionId: context.sessionId }),
    discard: async (input, context) => (await edits()).discard(input.name, input.reason, { sessionId: context.sessionId }),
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
