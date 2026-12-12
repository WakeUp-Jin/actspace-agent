import { clearTrying, markSucceeded, markTrying, prepareLaunch, readApprovedState, recordFallback, type FallbackRecord, type LaunchChoice, type LaunchLevel, type StartupSelection } from "@actspace/boot";
import type { SharedArtifactModule } from "@actspace/cordis-adapter";
import { errorText, withoutBundle } from "@actspace/harness-control";
import { finishPendingEdit, migrateToMyAgent, refreshSelection, type FinishPendingResult } from "@actspace/plugin-manager";
import { writeAgentRecord } from "@actspace/roster";
import { hostSharedModules } from "../harness/default-harness.js";
import { runtimeInstallation } from "../harness/plugin-paths.js";
import type { LaunchSelection } from "../harness/agent-host-port.js";
import type { HostSelection } from "../profiles/composition.js";
import { customLoaderRowId } from "../profiles/composition.js";
import { lowerChoice } from "../harness/launch-choice.js";
import { harnessArtifactRoot, loadHostSelection } from "../profiles/host-selection.js";
import { RuntimeProfileConflictError } from "./errors.js";
import { getService } from "@actspace/cordis-adapter";
import { AGENT_RUNTIME_SERVICE } from "../service-keys.js";
import type { BootedRuntimeProfile } from "./boot.js";

/**
 * Pass as `launchWithFallback`'s `started` (with the booted profile): writes the restart results this startup queued
 * (a `pending` edit merged or failed) into the Sessions that submitted them. Results queued before the Host started
 * were already written while the Agent runtime initialized.
 */
export async function deliverRestartNotices(profile: Pick<BootedRuntimeProfile, "context">): Promise<void> {
  await getService(profile.context, AGENT_RUNTIME_SERVICE)?.deliverRestartNotices();
}

/** What one startup attempt gets: pass both to `bootProfileRuntime` (`launch`, `hostSelection`). */
export type LaunchAttempt = { readonly launch: LaunchSelection; readonly hostSelection?: HostSelection };

function filterBundles(selection: StartupSelection, bundles: readonly string[], onSkip?: (name: string) => void): StartupSelection {
  const removed = new Set(bundles);
  let hostPatch = selection.hostPatch;
  let harnessPatch = selection.harnessPatch;
  // A dependent removed on one side can itself own entries on the other side.
  for (const name of removed) {
    for (const side of ["host", "harness"] as const) {
      const patch = side === "host" ? hostPatch : harnessPatch;
      if (!patch) continue;
      const result = withoutBundle(patch, name);
      if (side === "host") hostPatch = result.patch; else harnessPatch = result.patch;
      for (const dependent of result.dependents) removed.add(dependent);
    }
  }
  for (const name of removed) onSkip?.(name);
  return { ...selection, bundles: Object.fromEntries(Object.entries(selection.bundles).filter(([name]) => !removed.has(name))), ...(hostPatch ? { hostPatch } : {}), ...(harnessPatch ? { harnessPatch } : {}) };
}

/** One-shot CLI runs use only approved state and never record attempts or fallbacks. */
export async function launchApprovedReadOnly<T>(options: { dataRoot: string; boot: (attempt: LaunchAttempt) => Promise<T>; onSkip: (bundle: string, error: unknown) => void }): Promise<T> {
  let selection = (await readApprovedState(options.dataRoot)).approved;
  for (;;) {
    let hostSelection: HostSelection | undefined;
    try {
      hostSelection = await loadHostSelection(options.dataRoot, selection);
      return await options.boot({ launch: { level: selection ? "approved" : "builtin", ...(selection ? { selection } : {}), refreshed: true, readOnly: true }, ...(hostSelection ? { hostSelection } : {}) });
    } catch (error) {
      if (!selection) throw error;
      const text = errorText(error);
      const plugin = culprit(error, hostSelection);
      const bundle = Object.keys(selection.bundles).find(name => plugin === `custom.${name}` || text.includes(selection!.bundles[name]!) || text.includes(`bundle "${name}"`));
      if (!bundle) throw error;
      selection = filterBundles(selection, [bundle], name => options.onSkip(name, error));
    }
  }
}

export type LaunchResult<T> = {
  readonly value: T;
  /** The level that started. */
  readonly level: LaunchLevel;
  /** Its commit; absent at `builtin`. */
  readonly commit?: string;
  /** Host fallbacks this startup recorded, oldest first (a crashed earlier attempt included). */
  readonly fallbacks: readonly FallbackRecord[];
  /** Set when a `pending` edit was tried this startup. */
  readonly pending?: FinishPendingResult;
};

export type LaunchOptions<T> = {
  readonly dataRoot: string;
  /** The settings switch: start the built-in Harness and Host only. */
  readonly customDisabled: boolean;
  readonly disabledBundles?: readonly string[];
  /** Starts the Host with this attempt; throws when it does not start (it cleans up after itself, like `bootProfileRuntime`). */
  readonly boot: (attempt: LaunchAttempt) => Promise<T>;
  /** Runs once the level is settled (a `pending` edit merged or not), e.g. to write restart results into Sessions. */
  readonly started?: (value: T) => Promise<void>;
  /** A failure after the Host started (recording the outcome, `started`); the Host keeps running. */
  readonly onError?: (error: unknown) => void;
  /**
   * Before choosing a level: move the self-written plugins from before the Agents (root `harness.yml`, the Host-wide approved
   * selection) into the global Agent 「我的 Agent」 and send the base back to the built-in Harness (plan D2; once, marker-guarded).
   * Default on; `false` keeps the base's own approved state as it is (tests of the startup levels).
   */
  readonly migrateLegacy?: boolean;
  readonly now?: () => Date;
  /** Tests: the shared modules and `plugin-types/` artifacts are rebuilt against; default the running app's. */
  readonly sharedModules?: () => Promise<readonly SharedArtifactModule[]>;
  readonly typesRoot?: string;
};

/**
 * Startup with fallback (design V1-03 §4, plan T3.9–T3.10). The launcher picks the highest level (`pending`, `approved`,
 * `last-good`, `builtin`); each attempt marks `trying`, rebuilds artifacts made for another app version, loads the
 * Host side of the selection, and starts the Host. When the Host does not start, the failure is recorded (`host`
 * fallback; at `pending` the edit becomes `restart-failed`) and the next level with another commit is tried. A
 * started `pending` is merged into `main` and promoted. `builtin` failing throws: nothing lower exists. A Harness
 * bundle that fails inside a started Host is HarnessControl's to skip; the Host level stays.
 */
export async function launchWithFallback<T>(options: LaunchOptions<T>): Promise<LaunchResult<T>> {
  const { dataRoot } = options;
  const now = options.now ?? (() => new Date());
  const artifactRoot = harnessArtifactRoot(dataRoot);
  // Records are compared by content, not by count: the list keeps only the latest 20.
  const known = new Set((await readApprovedState(dataRoot).catch(() => ({ fallbacks: [] as FallbackRecord[] }))).fallbacks.map(record => JSON.stringify(record)));
  if (options.migrateLegacy !== false) {
    // A migration that did not finish keeps its marker and is picked up at the next start; this start goes on with the base's current state.
    const migration = await migrateToMyAgent({ dataRoot, now, createAgent: input => writeAgentRecord(dataRoot, { ...input, origin: "migrated" }).then(() => undefined) });
    if (migration.status === "failed") options.onError?.(migration.error);
  }
  const failed = new Set<string>();
  let pending: FinishPendingResult | undefined;
  let choice: LaunchChoice;
  try {
    const prepared = await prepareLaunch(dataRoot, { customDisabled: options.customDisabled, now });
    choice = prepared;
    if (prepared.crashedPending) {
      // The previous start crashed while loading the `pending` edit: the edit gets the failure, once.
      failed.add(prepared.crashedPending.commit);
      pending = await finishPendingEdit({ dataRoot, now }, { ok: false, error: new Error(prepared.crashedPending.message) });
    }
  } catch (error) {
    // The state cannot be read or written (disk, permissions): the built-in Harness needs none of it.
    options.onError?.(error);
    choice = { level: "builtin" };
  }
  let sharedModules: Promise<readonly SharedArtifactModule[]> | undefined;
  const shared = () => sharedModules ??= (options.sharedModules ?? (() => hostSharedModules(runtimeInstallation().resolveModule)))();
  const done = async (value: T, level: LaunchLevel, commit?: string): Promise<LaunchResult<T>> => {
    try { await options.started?.(value); } catch (error) { options.onError?.(error); }
    let fallbacks: FallbackRecord[] = [];
    try { fallbacks = (await readApprovedState(dataRoot)).fallbacks.filter(record => !known.has(JSON.stringify(record))); } catch (error) { options.onError?.(error); }
    return { value, level, ...(commit ? { commit } : {}), fallbacks, ...(pending ? { pending } : {}) };
  };
  for (;;) {
    const selection = choice.selection;
    if (choice.level === "builtin" || selection === undefined) {
      const value = await options.boot({ launch: { level: "builtin", refreshed: true, customDisabled: options.customDisabled } });
      try { await markSucceeded(dataRoot, "builtin"); } catch (error) { options.onError?.(error); }
      return done(value, "builtin");
    }
    let attempt: LaunchAttempt | undefined;
    let value: T;
    try {
      await markTrying(dataRoot, selection.commit, now);
      const modules = await shared();
      const enabled = options.disabledBundles?.length ? filterBundles(selection, options.disabledBundles) : selection;
      const refreshed = (await refreshSelection({ dataRoot, artifactRoot, sharedModules: modules,
        typesRoot: options.typesRoot ?? runtimeInstallation().pluginTypesRoot, launch: { ...choice, selection: enabled } })).launch;
      const hostSelection = await loadHostSelection(dataRoot, withoutSkipped(refreshed.selection!, refreshed.skip ?? []));
      attempt = { launch: { ...refreshed, refreshed: true, sharedModules: modules, customDisabled: options.customDisabled }, ...(hostSelection ? { hostSelection } : {}) };
      value = await options.boot(attempt);
    } catch (error) {
      if (error instanceof RuntimeProfileConflictError) {
        // Another process holds the profile: not this selection's failure.
        try { await clearTrying(dataRoot); } catch (cause) { options.onError?.(cause); }
        throw error;
      }
      failed.add(selection.commit);
      const pluginId = culprit(error, attempt?.hostSelection);
      // Recording the failure must not stop the fall to the next level.
      try {
        if (choice.level === "pending") pending = await finishPendingEdit({ dataRoot, now }, { ok: false, error, ...(pluginId ? { pluginId } : {}) });
        else {
          const message = error instanceof Error ? error.message : String(error);
          await recordFallback(dataRoot, { at: now().toISOString(), scope: "host", commit: selection.commit, failure: { message, ...(error instanceof Error && error.stack ? { stack: error.stack } : {}), ...(pluginId ? { pluginId } : {}) } }, { clearTrying: true });
        }
      } catch (cause) { options.onError?.(cause); }
      let state;
      try { state = await readApprovedState(dataRoot); } catch (cause) { options.onError?.(cause); }
      choice = state ? lowerChoice(state, choice.level, failed) : { level: "builtin" };
      continue;
    }
    // The Host runs from here on: a failure to record the outcome is reported, never turned into another start.
    try {
      if (choice.level === "pending") pending = await finishPendingEdit({ dataRoot, now }, { ok: true });
      else await markSucceeded(dataRoot, choice.level, options.disabledBundles?.length ? selection : attempt.launch.selection);
    } catch (error) { options.onError?.(error); }
    return done(value, choice.level, (pending?.status === "applied" ? pending.commit : undefined) ?? attempt.launch.selection?.commit);
  }
}

/** The Host side of a selection without the bundles that did not rebuild (and the bundles that build on them). */
function withoutSkipped(selection: StartupSelection, skip: readonly { bundle: string }[]): StartupSelection {
  let hostPatch = selection.hostPatch;
  if (hostPatch === undefined || skip.length === 0) return selection;
  for (const item of skip) hostPatch = withoutBundle(hostPatch, item.bundle).patch;
  return { ...selection, hostPatch };
}

/** The custom plugin a Host start failure names: an artifact path or id, its plugin id, or its loader row `custom-<id>`. */
function culprit(error: unknown, selection: HostSelection | undefined): string | undefined {
  if (selection === undefined) return undefined;
  const text = errorText(error);
  for (const artifact of selection.artifacts) {
    const pluginId = artifact.manifest.plugin.pluginId;
    if (text.includes(artifact.root) || text.includes(artifact.artifactId) || text.includes(pluginId)) return pluginId;
  }
  for (const operation of selection.patch.operations) {
    if (operation.kind !== "replace" || !text.includes(customLoaderRowId(operation.target))) continue;
    const artifact = selection.artifacts.find((item) => item.artifactId === operation.artifactId);
    if (artifact) return artifact.manifest.plugin.pluginId;
  }
  return undefined;
}

/** 仅供评估容器：把外来选择重新发布到当前 Host，再走固定选择的正常启动校验。 */
export async function relocateForeignHarness(input: { readonly description: import("@actspace/harness-control").SelectionDescription; readonly artifactRoot: string; readonly dataRoot: string }): Promise<import("@actspace/harness-control").SelectionDescription> {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { relocatePluginArtifact } = await import("@actspace/cordis-adapter");
  const sharedModules = await hostSharedModules(runtimeInstallation().resolveModule);
  const ids = new Map<string, string>();
  for (const id of input.description.artifactIds) {
    if (!/^sha256-[a-f0-9]{64}$/.test(id)) throw new Error("Invalid foreign artifact identity");
    const root = join(input.artifactRoot, id);
    const manifest = JSON.parse(await readFile(join(root, "artifact.json"), "utf8"));
    const relocated = await relocatePluginArtifact({ artifactId: id, root, manifest }, { artifactRoot: harnessArtifactRoot(input.dataRoot), sharedModules });
    ids.set(id, relocated.artifactId);
  }
  return { ...input.description, artifactIds: input.description.artifactIds.map(id => ids.get(id)!), composition: { ...input.description.composition, entries: input.description.composition.entries.map(entry => ({ ...entry, ...(entry.artifactId ? { artifactId: ids.get(entry.artifactId) ?? entry.artifactId } : {}) })) } };
}
