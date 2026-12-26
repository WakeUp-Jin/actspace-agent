import type { CompositionEntry, Patch, PatchOperation } from "@actspace/bundle";
import { entryId, eventTypeId, pluginId, serviceId, type PluginArtifact, type PluginManifest } from "@actspace/cordis-adapter";
import { canonical, checkHarnessCompatibility, resolveHarnessPatch, type HarnessCompatibilityHost, type ResolvedComposition } from "@actspace/composition";
import type { BundlePatchOp, EditFailure, EffectiveTiming, HarnessProfile } from "./contracts.js";
import type { BundleContent, PluginContent } from "./read.js";

/** Fallback text for optional injects of custom plugins; the contract requires one. */
const OPTIONAL_FALLBACK = "插件自己处理服务不存在的情况";

/**
 * The artifact manifest for a bundle: plugin id `custom.<bundle>`, one behavior per plugin referenced
 * by `patch.yml`, behavior entry id = the plugin's manifest id. Service contracts are version 1.
 */
export function bundleManifest(name: string, bundle: Pick<BundleContent, "package" | "plugins">): PluginManifest {
  const plugins = [...bundle.plugins.values()];
  const unique = (values: string[]) => [...new Set(values)];
  return {
    schemaVersion: 1,
    pluginId: pluginId(`custom.${name}`),
    version: bundle.package.version,
    name,
    runtimeContract: "actspace.runtime.v2",
    source: { kind: "local-path", reference: `harness-bundle:${name}` },
    codecs: [],
    behaviors: plugins.map((plugin) => {
      const m = plugin.manifest;
      const optional = m.optionalInjects ?? [];
      return {
        entryId: entryId(m.id),
        module: `./plugins/${plugin.dir}/${plugin.entry.replace(/\.ts$/, ".js").replace(/\.mts$/, ".mjs")}`,
        required: true,
        enabled: true,
        config: {},
        host: { required: [...m.host.required], optional: [...m.host.optional] },
        frontend: null,
        provides: m.contributions.services.map(serviceId),
        injects: m.injects.map(serviceId),
        ...(optional.length > 0 ? { optionalInjects: optional.map(serviceId) } : {}),
        contracts: {
          services: {
            provides: m.contributions.services.map((id) => ({ id, version: 1 })),
            requires: [...m.injects.map((id) => ({ id, version: 1 })), ...optional.map((id) => ({ id, version: 1, optional: true, fallback: OPTIONAL_FALLBACK }))],
          },
          events: { provides: [], requires: [] },
        },
      };
    }),
    contributions: {
      services: unique(plugins.flatMap((plugin) => plugin.manifest.contributions.services)),
      events: unique(plugins.flatMap((plugin) => plugin.manifest.contributions.events)).map(eventTypeId),
      contributions: unique(plugins.flatMap((plugin) => plugin.manifest.contributions.tools)),
      tools: unique(plugins.flatMap((plugin) => plugin.manifest.contributions.tools)),
    },
  };
}

/** Stand-in artifact used while checking, before anything is built. Holds only the manifest. */
export function previewArtifact(name: string, bundle: Pick<BundleContent, "package" | "plugins">): PluginArtifact {
  return { artifactId: `preview:${name}`, root: "", manifest: { schemaVersion: 1, plugin: bundleManifest(name, bundle), files: [], sharedModules: [] } };
}

/** Built-in entry ids by where they are loaded (catalog `loaders`). `llm-service` is in both. */
export type BuiltinEntries = { harness: readonly string[]; host: readonly string[] };

export type ResolveCompositionInput = {
  builtin: BuiltinEntries;
  profile: HarnessProfile;
  /** Enabled bundles (from `readRepoAt`). */
  bundles: ReadonlyMap<string, BundleContent>;
  /** Built artifact per bundle; bundles without one get a preview (checking before the build). */
  artifacts?: ReadonlyMap<string, PluginArtifact>;
};

/** Where each custom plugin landed: entry id → bundle, plugin folder, and the side it changes. */
export type CustomEntry = { entryId: string; bundle: string; plugin: PluginContent; side: "harness" | "host"; kind: "insert" | "replace" };

export type ResolvedPatches = {
  harness: Patch;
  host: Patch;
  /** Artifacts referenced by the patches (built or preview), one per bundle that inserts or replaces. */
  artifacts: PluginArtifact[];
  custom: CustomEntry[];
};

export type ResolveCompositionResult = { ok: true; value: ResolvedPatches } | { ok: false; failures: EditFailure[] };

/**
 * Layers the composition in the order of design V1-02 §3: built-in entries (settings already applied by
 * the caller) → each enabled bundle's `patch.yml` in `harness.yml` order → `harness.yml` overrides.
 * Produces one Patch for Harness entries and one for Host entries.
 */
export function resolveComposition(input: ResolveCompositionInput): ResolveCompositionResult {
  const harnessIds = new Set(input.builtin.harness);
  const hostIds = new Set(input.builtin.host);
  const harnessOps: PatchOperation[] = [];
  const hostOps: PatchOperation[] = [];
  const failures: EditFailure[] = [];
  const artifacts = new Map<string, PluginArtifact>();
  const custom: CustomEntry[] = [];
  const known = () => [...new Set([...harnessIds, ...hostIds])].sort();
  const unknownTarget = (file: string, kind: string, target: string) => failures.push({
    stage: "check", file,
    message: `${kind} 的目标 "${target}" 不存在。`,
    judgement: "目标要写插件目录里的条目 id（harness_inspect 列出全部条目），或者前面的插件包 insert 进来的 id。",
    nextStep: `改成存在的条目 id。现有的条目：${known().join("、")}。`,
  });

  const apply = (op: BundlePatchOp, opId: string, file: string, bundleName: string | undefined) => {
    if ("insert" in op || "replace" in op) {
      const bundle = bundleName === undefined ? undefined : input.bundles.get(bundleName);
      const pluginPath = "insert" in op ? op.insert.plugin : op.replace.plugin;
      const plugin = bundle?.plugins.get(pluginPath.replace(/^\.\/plugins\//, ""));
      if (!bundle || !plugin || bundleName === undefined) {
        failures.push({ stage: "check", file, message: `找不到 ${pluginPath} 对应的插件。`, nextStep: "确认 plugins/ 下有这个文件夹，并且有 manifest.json。" });
        return;
      }
      let artifact = artifacts.get(bundleName);
      if (!artifact) {
        artifact = input.artifacts?.get(bundleName) ?? previewArtifact(bundleName, bundle);
        artifacts.set(bundleName, artifact);
      }
      if ("insert" in op) {
        const id = op.insert.id;
        if (harnessIds.has(id) || hostIds.has(id)) {
          failures.push({ stage: "check", file, message: `insert 的 id "${id}" 已经被占用。`, judgement: harnessIds.has(id) && input.builtin.harness.includes(id) ? "这是一个内置条目的 id。要替换它用 replace。" : "前面的插件包已经插入了同一个 id。", nextStep: `换一个 id，或者改用 replace: { target: ${id}, … }。` });
          return;
        }
        harnessIds.add(id);
        harnessOps.push({ id: opId, kind: "insert", entry: placeholderEntry(id, artifact, plugin) });
        custom.push({ entryId: id, bundle: bundleName, plugin, side: "harness", kind: "insert" });
        return;
      }
      const target = op.replace.target;
      if (!harnessIds.has(target) && !hostIds.has(target)) { unknownTarget(file, "replace", target); return; }
      if (harnessIds.has(target)) { harnessOps.push({ id: opId, kind: "replace", target, artifactId: artifact.artifactId, manifestEntryId: plugin.manifest.id }); custom.push({ entryId: target, bundle: bundleName, plugin, side: "harness", kind: "replace" }); }
      // A row both sides carry (llm-service, context-texts) changes in the Harness copy only; the Host's own copy stays built-in.
      if (hostIds.has(target) && !harnessIds.has(target)) { hostOps.push({ id: opId, kind: "replace", target, artifactId: artifact.artifactId, manifestEntryId: plugin.manifest.id }); custom.push({ entryId: target, bundle: bundleName, plugin, side: "host", kind: "replace" }); }
      return;
    }
    const target = "disable" in op ? op.disable : op.config.target;
    if (!harnessIds.has(target) && !hostIds.has(target)) {
      // Previous versions documented this opt-out in harness.yml. Its intent is already satisfied.
      if ("disable" in op && target === "browser-tools") return;
      unknownTarget(file, "disable" in op ? "disable" : "config", target);
      return;
    }
    // perf-allow: once per plugin edit submit, a plugin's own config block.
    const operation = (): PatchOperation => "disable" in op ? { id: opId, kind: "disable", target } : { id: opId, kind: "replace-config", target, config: structuredClone(op.config.config) as never };
    if (harnessIds.has(target)) harnessOps.push(operation());
    if (hostIds.has(target) && !harnessIds.has(target)) hostOps.push(operation());
  };

  for (const name of input.profile.bundles) {
    const bundle = input.bundles.get(name);
    if (!bundle) { failures.push({ stage: "check", file: "harness.yml", message: `启用的插件包 "${name}" 没有读到。`, nextStep: `确认 bundles/${name}/ 存在。` }); continue; }
    for (const [index, op] of bundle.patch.entries()) apply(op, `${name}#${index + 1}`, `bundles/${name}/patch.yml`, name);
  }
  for (const [index, op] of input.profile.overrides.entries()) apply(op, `profile#${index + 1}`, "harness.yml", undefined);
  const contextBundles = input.profile.bundles.flatMap(name => {
    const bundle = input.bundles.get(name);
    if (!bundle?.files.some(file => file.startsWith("context/"))) return [];
    const artifact = artifacts.get(name) ?? input.artifacts?.get(name) ?? previewArtifact(name, bundle);
    artifacts.set(name, artifact);
    return [{ name, artifactId: artifact.artifactId }];
  });
  if (contextBundles.length > 0) {
    if (!harnessIds.has("context-files")) unknownTarget("harness.yml", "context", "context-files");
    else {
      // Preserve the configured resident limit; bundle locations are always Host-owned.
      const configured = [...harnessOps].reverse().find(op => op.kind === "replace-config" && op.target === "context-files");
      const config = configured?.kind === "replace-config" && configured.config && typeof configured.config === "object" && !Array.isArray(configured.config) ? configured.config : {};
      harnessOps.push({ id: "context-files#host", kind: "replace-config", target: "context-files", config: { ...config, bundles: contextBundles } });
    }
  }
  if (failures.length > 0) return { ok: false, failures };
  return {
    ok: true,
    value: {
      harness: { id: "custom-bundles", provenance: "harness-repo", operations: harnessOps },
      host: { id: "custom-bundles-host", provenance: "harness-repo", operations: hostOps },
      artifacts: [...artifacts.values()],
      custom,
    },
  };
}

function placeholderEntry(id: string, artifact: PluginArtifact, plugin: PluginContent): CompositionEntry {
  const manifest = artifact.manifest.plugin;
  const behavior = manifest.behaviors.find((row) => row.entryId === plugin.manifest.id);
  return {
    entryId: id, manifestEntryId: plugin.manifest.id, artifactId: artifact.artifactId, pluginId: manifest.pluginId, pluginVersion: manifest.version,
    module: behavior?.module ?? "", required: true, enabled: true, config: {},
    requiredCapabilities: plugin.manifest.host.required, optionalCapabilities: plugin.manifest.host.optional,
    provides: plugin.manifest.contributions.services, injects: plugin.manifest.injects,
    ...(plugin.manifest.optionalInjects?.length ? { optionalInjects: plugin.manifest.optionalInjects } : {}),
    frontendRequired: false, provenance: manifest.source.reference, state: "candidate",
  };
}

export type CheckCompositionInput = {
  /** The built-in Harness composition and its artifacts (`prepareDefaultHarnessArtifact`). */
  base: { composition: ResolvedComposition; artifacts: readonly PluginArtifact[] };
  patches: ResolvedPatches;
  host: HarnessCompatibilityHost;
};

export type CheckCompositionResult = { ok: true; composition: ResolvedComposition } | { ok: false; failures: EditFailure[] };

/**
 * Applies the Harness patch and checks that the result still holds together: every injected
 * service has a provider, tool names are unique, contracts and capabilities match.
 */
export function checkComposition(input: CheckCompositionInput): CheckCompositionResult {
  let composition: ResolvedComposition;
  try {
    composition = resolveHarnessPatch(input.base.composition, input.patches.harness, [...input.base.artifacts, ...input.patches.artifacts]);
  } catch (error) {
    return { ok: false, failures: [{ stage: "check", message: `组合不成立：${(error as Error).message}`, nextStep: "按消息改正 patch.yml 或 harness.yml。" }] };
  }
  const failures: EditFailure[] = [];
  const active = composition.entries.filter((entry) => entry.enabled && entry.state !== "skipped");
  const hostServices = new Set(input.host.services.map((contract) => contract.id));
  const providers = new Map<string, string[]>();
  for (const entry of active) for (const service of entry.provides) providers.set(service, [...(providers.get(service) ?? []), entry.entryId]);

  const missing = new Map<string, string[]>();
  for (const entry of active) for (const service of entry.injects) {
    if (!providers.has(service) && !hostServices.has(service)) missing.set(service, [...(missing.get(service) ?? []), entry.entryId]);
  }
  const disabled = new Set(composition.entries.filter((entry) => !entry.enabled || entry.state === "skipped").map((entry) => entry.entryId));
  for (const [service, dependents] of missing) {
    const formerProvider = input.base.composition.entries.find((entry) => entry.provides.includes(service));
    failures.push({
      stage: "check",
      message: `服务 ${service} 没有提供者。`,
      judgement: `依赖它的插件：${dependents.join("、")}。${formerProvider && disabled.has(formerProvider.entryId) ? `原来提供它的是 ${formerProvider.entryId}，这次被停用了。` : ""}`,
      nextStep: formerProvider && disabled.has(formerProvider.entryId) ? `不要停用 ${formerProvider.entryId}，或者让替代的插件提供 ${service}，或者把 ${dependents.join("、")} 也一起停用。` : `让某个插件提供 ${service}，或者去掉对它的依赖。`,
    });
  }

  const toolOwners = new Map<string, string>();
  for (const entry of active) for (const tool of entryTools(entry, composition, input.patches.custom)) {
    const other = toolOwners.get(tool);
    if (other) failures.push({ stage: "check", pluginId: entry.pluginId, message: `工具名 ${tool} 冲突。`, judgement: `${other} 和 ${entry.entryId} 都提供工具 ${tool}。`, nextStep: `给其中一个工具改名，或者用 replace 代替 insert，或者停用 ${other}。` });
    else toolOwners.set(tool, entry.entryId);
  }

  const reported = new Set(missing.keys());
  for (const diagnostic of checkHarnessCompatibility(composition, input.patches.artifacts, input.host)) {
    const service = /^Incompatible services contract (.+)$/.exec(diagnostic.message)?.[1];
    if (service && reported.has(service)) continue;
    failures.push({ stage: "check", message: diagnostic.entryId ? `${diagnostic.entryId}：${diagnostic.message}` : diagnostic.message, ...(diagnostic.code === "RESTART_REQUIRED" ? { judgement: "这项改动要重启应用才能加载。" } : {}), nextStep: "按消息改正插件清单（manifest.json）或 patch.yml。" });
  }
  return failures.length > 0 ? { ok: false, failures } : { ok: true, composition };
}

/** Tools an entry contributes: a custom plugin's manifest, or a single-behavior built-in manifest. */
function entryTools(entry: CompositionEntry, composition: ResolvedComposition, custom: readonly CustomEntry[]): readonly string[] {
  const own = custom.find((item) => item.side === "harness" && item.entryId === entry.entryId);
  if (own && entry.manifestEntryId === own.plugin.manifest.id) return own.plugin.manifest.contributions.tools;
  const manifest = composition.manifests.find((item) => item.pluginId === entry.pluginId);
  if (!manifest || manifest.behaviors.length !== 1) return [];
  return manifest.contributions.tools ?? [];
}

/** The kernel plugin that loads context text bundles; the Host writes its `bundles` config whenever a bundle carries `context/` files. */
export const CONTEXT_FILES_ENTRY = "context-files";

/** Whether a change to this entry is only the Host-owned bundle list (no code of the kernel plugin changed). */
export function isContextBundleListChange(change: { entryId: string; change: string }): boolean {
  return change.entryId === CONTEXT_FILES_ENTRY && change.change === "config";
}

export type ChangedEntry = { entryId: string; side: "harness" | "host"; change: "added" | "removed" | "artifact" | "config" };

/** Entries that differ between two Harness compositions: added, removed (or disabled), new artifact, new config. */
export function changedEntries(before: readonly CompositionEntry[], after: readonly CompositionEntry[]): ChangedEntry[] {
  const isActive = (entry: CompositionEntry | undefined) => entry !== undefined && entry.enabled && entry.state !== "skipped";
  const old = new Map(before.map((entry) => [entry.entryId, entry]));
  const next = new Map(after.map((entry) => [entry.entryId, entry]));
  const out: ChangedEntry[] = [];
  for (const id of [...new Set([...old.keys(), ...next.keys()])].sort()) {
    const a = old.get(id);
    const b = next.get(id);
    if (!isActive(a) && isActive(b)) out.push({ entryId: id, side: "harness", change: "added" });
    else if (isActive(a) && !isActive(b)) out.push({ entryId: id, side: "harness", change: "removed" });
    else if (a && b && isActive(a)) {
      if (a.artifactId !== b.artifactId || a.pluginId !== b.pluginId || a.module !== b.module || a.manifestEntryId !== b.manifestEntryId) out.push({ entryId: id, side: "harness", change: "artifact" });
      else if (canonical(a.config) !== canonical(b.config)) out.push({ entryId: id, side: "harness", change: "config" });
    }
  }
  return out;
}

/** Host entries whose operations differ between two Host patches. */
export function changedHostEntries(before: Patch, after: Patch): ChangedEntry[] {
  const byTarget = (patch: Patch) => {
    const map = new Map<string, string[]>();
    for (const op of patch.operations) {
      const target = op.kind === "insert" ? op.entry.entryId : op.target;
      const { id: _id, ...rest } = op;
      map.set(target, [...(map.get(target) ?? []), canonical(rest)]);
    }
    return map;
  };
  const a = byTarget(before);
  const b = byTarget(after);
  return [...new Set([...a.keys(), ...b.keys()])].sort()
    .filter((target) => canonical(a.get(target) ?? []) !== canonical(b.get(target) ?? []))
    .map((target) => ({ entryId: target, side: "host" as const, change: !a.has(target) ? "added" as const : !b.has(target) ? "removed" as const : "artifact" as const }));
}

/** Which parts of the repository a diff touches: bundle names (from `bundles/<name>/…`) and whether `harness.yml` changes how existing bundles layer. */
export type TouchedParts = { bundles: ReadonlySet<string>; contextBundles?: ReadonlySet<string>; profile: boolean };

/**
 * `harness.yml` counts as touched only when it changes more than the set of enabled bundles: the overrides differ, or
 * bundles that stay enabled change their order. Enabling or disabling one bundle does not move the others (its own
 * files, or its removal, already show up). Without both profiles any change to `harness.yml` counts.
 */
export function touchedParts(changedPaths: readonly string[], profiles?: { before: HarnessProfile; after: HarnessProfile }): TouchedParts {
  const bundles = new Set<string>();
  const contextBundles = new Set<string>();
  let profileFile = false;
  for (const path of changedPaths) {
    const name = /^bundles\/([^/]+)\//.exec(path)?.[1];
    if (name) { bundles.add(name); if (path.startsWith(`bundles/${name}/context/`)) contextBundles.add(name); }
    else if (path === "harness.yml") profileFile = true;
  }
  if (!profileFile || !profiles) return { bundles, contextBundles, profile: profileFile };
  const kept = (names: readonly string[], other: readonly string[]) => names.filter((name) => other.includes(name));
  for (const name of [...profiles.before.bundles, ...profiles.after.bundles]) if (profiles.before.bundles.includes(name) !== profiles.after.bundles.includes(name)) { bundles.add(name); contextBundles.add(name); }
  const reordered = canonical(kept(profiles.before.bundles, profiles.after.bundles)) !== canonical(kept(profiles.after.bundles, profiles.before.bundles));
  return { bundles, contextBundles, profile: reordered || canonical(profiles.before.overrides) !== canonical(profiles.after.overrides) };
}

/**
 * The composition check runs on stand-in artifacts (`preview:<bundle>`), while the running composition and the approved
 * Host patch hold built artifact ids, so every custom entry looks "artifact"-changed against them. A custom entry whose
 * bundles have no changed file, with `harness.yml` unchanged, is the same plugin: drop that false change. Added, removed
 * and config changes are structural and stay.
 */
export function settleArtifactChanges(changes: readonly ChangedEntry[], custom: readonly CustomEntry[], touched: TouchedParts, contextBundles: ReadonlySet<string> = new Set()): ChangedEntry[] {
  if (touched.profile) return [...changes];
  return changes.filter((change) => {
    if (isContextBundleListChange(change)) return [...(touched.contextBundles ?? touched.bundles)].some(name => contextBundles.has(name));
    if (change.change !== "artifact") return true;
    const owners = custom.filter((item) => item.entryId === change.entryId && item.side === change.side);
    return owners.length === 0 || owners.some((item) => touched.bundles.has(item.bundle));
  });
}

export type EffectiveContext = {
  /** Compositions before and after the change; an entry is looked up in `after`, then `before`. */
  before: readonly CompositionEntry[];
  after: readonly CompositionEntry[];
  /** Entry ids of the built-in kernel (not tool plugins). Replacing one is still a kernel change. */
  kernelEntries: ReadonlySet<string>;
  /** Entry ids whose plugin declares `contributions.contextSources`. */
  contextSourceEntries: ReadonlySet<string>;
  /** The plugin-authoring plugin's own entry ids. */
  selfEntries: ReadonlySet<string>;
};

export type EffectiveDecision = { effective: EffectiveTiming; entries: { entryId: string; effective: EffectiveTiming; reason: string }[] };

const ORDER: readonly EffectiveTiming[] = ["next-step", "idle", "restart"];

/** Design V1-02 §6.2: the whole edit takes effect at the slowest timing any changed entry needs. */
export function classifyEffective(changes: readonly ChangedEntry[], context: EffectiveContext): EffectiveDecision {
  const injected = new Set<string>();
  for (const entry of [...context.before, ...context.after]) {
    if (!entry.enabled || entry.state === "skipped") continue;
    for (const service of [...entry.injects, ...(entry.optionalInjects ?? [])]) injected.add(`${entry.entryId}\0${service}`);
  }
  const usedByOthers = (entry: CompositionEntry) => entry.provides.some((service) => [...injected].some((key) => key.endsWith(`\0${service}`) && !key.startsWith(`${entry.entryId}\0`)));
  const entries = changes.map((change) => {
    const decide = (effective: EffectiveTiming, reason: string) => ({ entryId: change.entryId, effective: effective, reason });
    if (change.side === "host") return decide("restart", "Host 插件，重启应用后加载");
    if (context.selfEntries.has(change.entryId)) return decide("idle", "插件编写插件自己");
    if (context.kernelEntries.has(change.entryId)) return decide("idle", "内核插件");
    if (context.contextSourceEntries.has(change.entryId)) return decide("idle", "提供上下文来源");
    const entries = [context.after.find((entry) => entry.entryId === change.entryId), context.before.find((entry) => entry.entryId === change.entryId)].filter((entry): entry is CompositionEntry => entry !== undefined);
    if (entries.some(usedByOthers)) return decide("idle", "提供了别的插件依赖的服务");
    return decide("next-step", "工具插件，原地替换");
  });
  const effective = entries.reduce<EffectiveTiming>((slowest, entry) => (ORDER.indexOf(entry.effective) > ORDER.indexOf(slowest) ? entry.effective : slowest), "next-step");
  return { effective, entries };
}
