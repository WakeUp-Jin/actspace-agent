import { join } from "node:path";
import type { ApprovedState, LaunchLevel } from "@actspace/boot";
import type { CompositionEntry } from "@actspace/bundle";
import type { PluginManifest } from "@actspace/cordis-adapter";
import type { StartupReport } from "@actspace/harness-control";
import { classifyEffective, resolveComposition, type BuiltinEntries, type CustomEntry, type EditFailure, type EditRecord, type EditStatus, type RepoContent } from "@actspace/harness-repo";
import type { InspectEdit, InspectGroup, InspectPlugin, InspectPluginDetail, InspectPluginsView, PluginState } from "./inspect-types.js";

export type * from "./inspect-types.js";

const STATUS_TEXT: Record<EditStatus, string> = {
  editing: "编辑中",
  evaluating: "评估中",
  "pending-review": "待审核",
  "approved-queued": "已批准，排队生效",
  "pending-idle": "等待空闲",
  "pending-restart": "等待重启",
  "needs-update": "需要更新",
  "apply-failed": "生效失败",
  "restart-failed": "重启后加载失败",
};
export function editStatusText(status: EditStatus): string { return STATUS_TEXT[status]; }

export type PluginsInput = {
  repo: RepoContent | null;
  commit: string | null;
  failures?: EditFailure[];
  builtinEntries: BuiltinEntries;
  builtinManifests: ReadonlyMap<string, PluginManifest>;
  /** The composition `main` runs now; absent before it mounts. */
  running: readonly CompositionEntry[] | undefined;
  state: ApprovedState;
  startup: StartupReport | undefined;
  customDisabled: boolean;
  timing: { kernelEntries: ReadonlySet<string>; contextSourceEntries: ReadonlySet<string>; selfEntries: ReadonlySet<string> };
  sourcesRoot: string;
  repoRoot: string;
  /** Built-in source info: entry file relative to the copy root. */
  builtinEntryFile: (id: string) => string | undefined;
};

type Node = { id: string; provides: readonly string[]; injects: readonly string[] };

/** The `plugins` tree: built-in plugins first, then each bundle (enabled in `harness.yml` order, then the disabled ones). */
export function pluginsView(input: PluginsInput, plugin?: string): InspectPluginsView {
  const running = input.running ?? [];
  const runningById = new Map(running.map((entry) => [entry.entryId, entry]));
  const skipped = new Map((input.startup?.skipped ?? []).map((item) => [item.bundle, item]));
  const level = input.startup?.level ?? null;
  const resolved = input.repo ? resolveComposition({ builtin: input.builtinEntries, profile: input.repo.profile, bundles: input.repo.bundles }) : undefined;
  const custom: CustomEntry[] = resolved?.ok ? resolved.value.custom : [];
  const failures = [...(input.failures ?? []), ...(resolved && !resolved.ok ? resolved.failures : [])];
  const hostPatch = startedSelection(input.state, level)?.hostPatch;
  const hostDisabled = new Set((hostPatch?.operations ?? []).flatMap((op) => (op.kind === "disable" || op.kind === "remove" ? [op.target] : [])));
  // Who turned a built-in entry off: the first enabled bundle (in `harness.yml` order) whose `patch.yml` disables it, else `harness.yml`.
  const disabledByTarget = new Map<string, string>();
  const noteDisable = (op: { disable: string } | object, by: string) => { if ("disable" in op && !disabledByTarget.has(op.disable)) disabledByTarget.set(op.disable, by); };
  for (const [name, bundle] of input.repo?.bundles ?? []) for (const op of bundle.patch) noteDisable(op, name);
  for (const op of input.repo?.profile.overrides ?? []) noteDisable(op, "harness.yml");
  const customByTarget = new Map(custom.filter((item) => item.kind === "replace").map((item) => [`${item.side}\0${item.entryId}`, item]));

  // Every provider and consumer this app has: the running Harness entries and the Host's built-in ones.
  const nodes: Node[] = [
    ...running.filter((entry) => entry.enabled && entry.state !== "skipped").map((entry) => ({ id: entry.entryId, provides: entry.provides, injects: [...entry.injects, ...(entry.optionalInjects ?? [])] })),
    ...input.builtinEntries.host.filter((id) => !input.builtinEntries.harness.includes(id)).flatMap((id) => {
      const behavior = input.builtinManifests.get(id)?.behaviors[0];
      return behavior ? [{ id, provides: behavior.provides ?? [], injects: [...(behavior.injects ?? []), ...(behavior.optionalInjects ?? [])] }] : [];
    }),
  ];
  const dependents = (id: string, provides: readonly string[]) => [...new Set(nodes.filter((node) => node.id !== id && node.injects.some((service) => provides.includes(service))).map((node) => node.id))].sort();
  const effective = (id: string, side: "harness" | "host") => {
    const decision = classifyEffective([{ entryId: id, side, change: "artifact" }], { before: running, after: running, ...input.timing }).entries[0]!;
    return { effective: decision.effective, effectiveReason: decision.reason };
  };

  const builtin: InspectPlugin[] = [];
  const sides = (id: string): ("harness" | "host")[] => [...(input.builtinEntries.harness.includes(id) ? ["harness" as const] : []), ...(input.builtinEntries.host.includes(id) ? ["host" as const] : [])];
  for (const id of [...new Set([...input.builtinEntries.harness, ...input.builtinEntries.host])].sort()) {
    const manifest = input.builtinManifests.get(id);
    const behavior = manifest?.behaviors[0];
    for (const side of sides(id)) {
      const entry = side === "harness" ? runningById.get(id) : undefined;
      const replacement = customByTarget.get(`${side}\0${id}`);
      let state: PluginState = "运行中";
      let replacedBy: string | undefined;
      if (side === "harness") {
        if (entry === undefined) state = "未启用";
        else if (entry.pluginId.startsWith("custom.")) { state = "被替换"; replacedBy = `${entry.pluginId.slice("custom.".length)}/${replacement?.plugin.dir ?? entry.manifestEntryId ?? ""}`; }
        else if (entry.state === "failed") state = "加载失败";
        else if (!entry.enabled || entry.state === "skipped") state = "未启用";
      } else if (hostDisabled.has(id)) state = "未启用";
      else if (replacement && level !== "builtin" && level !== null && !skipped.has(replacement.bundle) && hostPatch?.operations.some((op) => op.kind === "replace" && op.target === id)) { state = "被替换"; replacedBy = `${replacement.bundle}/${replacement.plugin.dir}`; }
      const provides = [...(entry?.provides ?? behavior?.provides ?? [])];
      const disabledBy = state === "未启用" ? disabledByTarget.get(id) : undefined;
      builtin.push({
        id, side, source: "内置", pluginId: manifest?.pluginId ?? entry?.pluginId ?? id, version: manifest?.version ?? entry?.pluginVersion ?? "",
        state, ...(replacedBy ? { replacedBy } : {}), ...(disabledBy ? { disabledBy } : {}),
        tools: [...(manifest?.contributions.tools ?? [])], provides, injects: [...(entry?.injects ?? behavior?.injects ?? [])],
        ...((entry?.optionalInjects ?? behavior?.optionalInjects)?.length ? { optionalInjects: [...(entry?.optionalInjects ?? behavior?.optionalInjects ?? [])] } : {}),
        dependents: dependents(id, provides), ...effective(id, side),
      });
    }
  }

  const groups: InspectGroup[] = [{ name: "内置", enabled: true, plugins: builtin }];
  for (const [bundle] of input.repo?.bundles ?? []) {
    const failed = skipped.get(bundle);
    const notLoaded = input.customDisabled || level === "builtin" || level === null;
    const plugins = custom.filter((item) => item.bundle === bundle).map((item): InspectPlugin => {
      const manifest = item.plugin.manifest;
      const entry = item.side === "harness" ? runningById.get(item.entryId) : undefined;
      // The Harness side is read from what runs now (an edit applied after startup is running too); the Host side from what this start loaded.
      const mine = entry?.pluginId === `custom.${bundle}` ? entry : undefined;
      let state: PluginState;
      if (mine) state = mine.state === "failed" ? "加载失败" : mine.enabled && mine.state !== "skipped" ? "运行中" : "未启用";
      else if (failed) state = "加载失败";
      else if (notLoaded) state = "本次未加载";
      else if (item.side === "harness") state = "本次未加载";
      else state = hostPatch?.operations.some((op) => op.kind === "replace" && op.target === item.entryId) ? "运行中" : "本次未加载";
      const failure = state === "加载失败" && failed ? failed : undefined;
      const copiedFrom = manifest.copiedFrom;
      const original = copiedFrom ? builtinOf(input.builtinManifests, copiedFrom.plugin) : undefined;
      const builtinVersion = original?.manifest.version ?? null;
      return {
        id: item.entryId, side: item.side, source: `插件包 ${bundle}`, folder: item.plugin.dir, pluginId: `custom.${bundle}`, version: input.repo!.bundles.get(bundle)!.package.version,
        state, ...(failure ? { failure: { message: failure.message, ...(failure.stack ? { stack: failure.stack } : {}), ...(failure.dependsOn ? { dependsOn: failure.dependsOn } : {}) } } : {}),
        tools: [...manifest.contributions.tools], provides: [...manifest.contributions.services], injects: [...manifest.injects],
        ...(manifest.optionalInjects?.length ? { optionalInjects: [...manifest.optionalInjects] } : {}),
        dependents: dependents(item.entryId, manifest.contributions.services), ...effective(item.entryId, item.side),
        ...(copiedFrom ? { copy: copyInfo({ plugin: original?.id ?? copiedFrom.plugin, version: copiedFrom.version }, builtinVersion) } : {}),
      };
    });
    groups.push({ name: bundle, enabled: true, ...(failed && !plugins.some((item) => item.state === "运行中") ? { failure: { message: failed.message, ...(failed.stack ? { stack: failed.stack } : {}) } } : {}), plugins });
  }
  for (const bundle of input.repo?.disabledBundles ?? []) groups.push({ name: bundle, enabled: false, plugins: [] });

  const view: InspectPluginsView = {
    query: "plugins", commit: input.commit,
    profile: input.repo ? { bundles: [...input.repo.profile.bundles], overrides: input.repo.profile.overrides.length } : null,
    groups, ...(failures.length > 0 ? { failures } : {}),
  };
  if (plugin === undefined) return view;
  const detail = pluginDetail(plugin, groups, input, custom, runningById);
  return { ...view, plugin: detail };
}

/** `copiedFrom.plugin` is the built-in's plugin id (`actspace.filesystem-read`); older copies may hold the catalog id. */
function builtinOf(manifests: ReadonlyMap<string, PluginManifest>, plugin: string): { id: string; manifest: PluginManifest } | undefined {
  const direct = manifests.get(plugin);
  if (direct) return { id: plugin, manifest: direct };
  for (const [id, manifest] of manifests) if (manifest.pluginId === plugin) return { id, manifest };
  return undefined;
}

function copyInfo(copiedFrom: { plugin: string; version: string }, builtinVersion: string | null): NonNullable<InspectPlugin["copy"]> {
  const stale = builtinVersion !== copiedFrom.version;
  return {
    from: copiedFrom.plugin, copiedVersion: copiedFrom.version, builtinVersion, stale,
    ...(stale ? { note: builtinVersion === null ? `内置插件 ${copiedFrom.plugin} 已经不存在。` : `副本复制自 ${copiedFrom.plugin} ${copiedFrom.version}，内置的现在是 ${builtinVersion}。对照新版本的源码副本看看要不要跟进。` } : {}),
  };
}

/** Looks a plugin up by entry id, `<bundle>/<folder>`, folder name or plugin id. */
function pluginDetail(query: string, groups: InspectGroup[], input: PluginsInput, custom: CustomEntry[], runningById: ReadonlyMap<string, CompositionEntry>): InspectPluginDetail {
  const all = groups.flatMap((group) => group.plugins);
  const match = all.find((item) => item.source !== "内置" && (`${item.source.slice("插件包 ".length)}/${item.folder}` === query))
    ?? all.find((item) => item.id === query && item.source === "内置")
    ?? all.find((item) => item.id === query)
    ?? all.find((item) => item.folder === query || item.pluginId === query);
  if (!match) {
    const known = [...new Set(all.map((item) => (item.source === "内置" ? item.id : `${item.source.slice("插件包 ".length)}/${item.folder}`)))].sort();
    throw new InspectInputError(`没有找到插件 ${query}。可以用的 id：${known.join("、")}。`);
  }
  if (match.source === "内置") {
    const manifest = input.builtinManifests.get(match.id)!;
    const entry = runningById.get(match.id);
    const config = entry && !entry.pluginId.startsWith("custom.") ? entry.config : manifest.behaviors[0]?.config ?? {};
    return { ...match, config, manifest, sourceLocation: { root: join(input.sourcesRoot, match.id), entry: input.builtinEntryFile(match.id) ?? "src/plugin.ts", readOnly: true } };
  }
  const bundle = match.source.slice("插件包 ".length);
  const item = custom.find((row) => row.bundle === bundle && row.plugin.dir === match.folder)!;
  const entry = runningById.get(match.id);
  const config = entry?.pluginId === `custom.${bundle}` ? entry.config : {};
  return { ...match, config, manifest: item.plugin.manifest, sourceLocation: { root: join(input.repoRoot, "bundles", bundle, "plugins", item.plugin.dir), entry: item.plugin.entry, readOnly: true } };
}

/** The selection this start loaded: the level's own one, or the approved one when a started `pending` was already merged. */
function startedSelection(state: ApprovedState, level: LaunchLevel | null) {
  if (level === "pending") return state.pending ?? state.approved;
  if (level === "approved") return state.approved;
  if (level === "last-good") return state.lastGood;
  return undefined;
}

export function editView(record: EditRecord, behindMain: number): InspectEdit {
  return {
    name: record.displayName ?? record.name, purpose: record.purpose, worktree: record.worktree, baseCommit: record.baseCommit, branch: record.branch,
    status: record.status, statusText: STATUS_TEXT[record.status], behindMain, ...(record.failure ? { failure: record.failure } : {}),
  };
}

/** A bad `harness_inspect` argument (unknown plugin). Recognised by `name`. */
export class InspectInputError extends Error {
  override readonly name = "InspectInputError" as const;
}
