import type { RuntimeHostDescriptor } from "@actspace/shared/runtime-v2";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyPatch, artifactEntryResolver, composeRuntime, type ResolvedComposition } from "@actspace/composition";
import type { Bundle, CompositionEntry, Patch, Profile } from "@actspace/bundle";
import { entryId, pluginId, serviceId } from "@actspace/cordis-adapter";
import type { CordisTransportPatch, PluginArtifact, PluginManifest } from "@actspace/cordis-adapter";
import { manifest as agentServiceManifest } from "@actspace/agent-service/manifest";
import { manifest as hostManifest } from "@actspace/agent-host/manifest";
import { manifest as headlessManifest } from "@actspace/headless/manifest";
import { BASE_BUNDLE } from "./base.bundle.js";
import { KERNEL_BUNDLE } from "./kernel.bundle.js";
import { PLUGIN_CATALOG, pluginCatalogEntry } from "../plugin-catalog.js";

/** The Host side of a launcher selection: its `hostPatch` (targets are catalog ids) and the verified artifacts it names. */
export type HostSelection = { readonly patch: Patch; readonly artifacts: readonly PluginArtifact[] };

export const RUNTIME_PROFILE_IDS = Object.freeze({
  headless: "actspace.headless",
  desktop: "actspace.desktop",
  host: "actspace.host",
} as const);

export type RuntimeProfileId = (typeof RUNTIME_PROFILE_IDS)[keyof typeof RUNTIME_PROFILE_IDS];

const DEPENDENCIES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "session.persistence": ["session.codec"],
  prompt: ["scope", "skills"],
  "agent.registry": ["scope", "session.persistence"],
  inbox: ["session.persistence"],
  compaction: ["session.persistence", "prompt", "llm"],
  "agent.loop": ["session.persistence", "prompt", "tools", "llm", "agent.registry", "inbox"],
  "subagent.agent": ["agent.loop", "tools", "session.persistence", "scope"],
  "subagent.explore": ["agent.loop", "tools", "session.persistence", "scope"],
});
function createBuiltinManifest(plugin: string, name: string, entries: readonly string[]): PluginManifest {
  return Object.freeze({
    schemaVersion: 1,
    pluginId: pluginId(plugin),
    version: "2.0.0",
    name,
    runtimeContract: "actspace.runtime.v2",
    source: { kind: "builtin" as const, reference: `builtin:${plugin}` },
    codecs: [],
    behaviors: Object.freeze(entries.map((id) => Object.freeze({
      entryId: entryId(id), module: `builtin:${id}`, required: true, enabled: true, config: {},
      host: { required: [], optional: [] }, frontend: null,
      provides: [serviceId(id)], injects: (DEPENDENCIES[id] ?? []).map(serviceId),
    }))),
    contributions: { services: Object.freeze(entries), events: [], contributions: Object.freeze(entries) },
  });
}
const kernelManifest = createBuiltinManifest("actspace.kernel", "ActSpace Runtime Kernel", KERNEL_BUNDLE.entries);
const coreManifest = createBuiltinManifest("actspace.core", "ActSpace Agent Core", BASE_BUNDLE.entries);
const kernelBundle: Bundle = Object.freeze({ id: KERNEL_BUNDLE.id, version: KERNEL_BUNDLE.version, manifests: Object.freeze([kernelManifest]), provenance: "builtin:actspace.kernel" });
/** Builtin Codecs are admitted by the plugin catalog's `codec` field; agent-service is the only Codec owner outside it. */
export async function loadBuiltinToolCodec(specifier: string, manifest: PluginManifest) {
  if (specifier === "./codec.js") {
    if (manifest.pluginId === agentServiceManifest.pluginId) return import("@actspace/agent-service/codec");
    const owner = PLUGIN_CATALOG.find(entry => entry.codec !== undefined && entry.manifest.pluginId === manifest.pluginId);
    if (owner?.codec !== undefined && owner.manifest.codecs.some(codec => codec.module === specifier)) return import(owner.codec) as Promise<{ readonly codecs: readonly import("@actspace/session-journal").EventCodec[] }>;
  }
  throw new Error(`No admitted builtin Codec for ${manifest.pluginId}/${specifier}.`);
}
/** Harness rows whose manifest the Host composes: a composition-disabled or skipped entry is not loaded into the Harness. */
export function toolTransportPatches(composition: ResolvedComposition) {
  return PLUGIN_CATALOG.filter(item => item.loaders.includes("harness") && item.admitOnHost === true).map(item => {
    const entry = composition.entries.find(entry => entry.pluginId === item.manifest.pluginId && entry.entryId === item.manifest.behaviors[0].entryId);
    return { id: item.id, disabled: !entry?.enabled || entry.state === "skipped" };
  });
}
/** Loader row id of a Host entry that a selection artifact replaced; the built-in row stays in `cordis.yml`, switched off. */
export function customLoaderRowId(catalogId: string): string { return `custom-${catalogId}`; }

/** Which bundle and artifact a Host patch operation came from, for an error the launcher can pin on that bundle (`<bundle>#<n>` is the id the repository gives its operations). */
function operationSource(operation: Patch["operations"][number]): string {
  const bundle = operation.id.includes("#") && !operation.id.startsWith("profile#") ? ` bundle "${operation.id.slice(0, operation.id.indexOf("#"))}"` : "";
  const artifact = operation.kind === "replace" ? ` artifact ${operation.artifactId}` : "";
  return bundle === "" && artifact === "" ? "" : ` (from${bundle}${artifact})`;
}

/** The fix for a Host patch aimed at a row Harnesses carry: install the change as a copy in the Harness (a Harness patch). */
function harnessCopyError(operation: Patch["operations"][number], target: string, reason: string): Error {
  return new Error(`Host patch operation ${operation.id}${operationSource(operation)} targets "${target}", which ${reason}. 改成在 harness 里装副本: change it with a Harness patch (a bundle's Harness side) so every Harness that should differ gets its own copy. A Host patch only applies to Host-only rows.`);
}

/**
 * Refuses a Host patch that touches a row Harnesses carry (the catalog says it loads in a `harness`): the Host copy only
 * serves Host code, so patching it would leave every Harness unchanged while the author thinks it worked. Checked when the
 * launcher reads the selection (`loadHostSelection`) and again when the Host loader table is made.
 */
export function assertHostPatchTargets(patch: Patch): void {
  for (const operation of patch.operations) {
    if (operation.kind === "insert") continue;
    const entry = pluginCatalogEntry(operation.target);
    if (!entry?.loaders.includes("harness")) continue;
    throw harnessCopyError(operation, operation.target, entry.loaders.includes("host") ? "has a copy in every Harness besides its Host row" : "loads inside each Harness, not on the Host");
  }
}

/** Host entry ids of the plugin catalog (loader `host`): the rows of `cordis.yml`, and the ids a selection's `hostPatch` targets. */
export function hostCatalogIds(): readonly string[] {
  return PLUGIN_CATALOG.filter(item => item.loaders.includes("host")).map(item => item.id);
}

/**
 * The Host loader table (one entry per `cordis.yml` row, keyed by catalog id) with a selection's `hostPatch` applied.
 * Most Host rows are not entries of the Profile composition (the Composer only describes the Bundles it admits), so
 * the patch applies here, to the rows the loader actually mounts. Only `replace`, `disable`, `remove` and
 * `replace-config` apply: a new Host plugin is not inserted by a patch.
 *
 * A row that also loads inside a Harness (`loaders` has `harness`) is not patched here: the Host copy only serves Host
 * code, and patching it would leave every Harness with the original. Such a change goes into the Harness as a copy.
 */
export function hostLoaderTable(selection?: HostSelection): readonly CompositionEntry[] {
  const table: CompositionEntry[] = PLUGIN_CATALOG.filter(item => item.loaders.includes("host")).map(item => {
    const behavior = item.manifest.behaviors[0];
    return {
      entryId: item.id, pluginId: item.manifest.pluginId, pluginVersion: item.manifest.version, module: item.module,
      required: behavior?.required ?? true, enabled: true, config: {}, requiredCapabilities: [...(behavior?.host.required ?? [])], optionalCapabilities: [...(behavior?.host.optional ?? [])],
      provides: [...(behavior?.provides ?? [])], injects: [...(behavior?.injects ?? [])], frontendRequired: false, provenance: item.manifest.source.reference, state: "candidate",
    };
  });
  if (selection === undefined) return table;
  const ids = hostCatalogIds();
  for (const operation of selection.patch.operations) {
    if (operation.kind === "insert") throw new Error(`Host patch operation ${operation.id} inserts "${operation.entry.entryId}"; Host rows can be replaced, switched off or reconfigured, not inserted. New plugins go into the Harness.`);
    assertHostPatchTargets({ ...selection.patch, operations: [operation] });
    if (!ids.includes(operation.target)) throw new Error(`Host patch operation ${operation.id} targets "${operation.target}", which is not a Host entry. Host entries: ${ids.join(", ")}.`);
  }
  return applyPatch(table, selection.patch, artifactEntryResolver(selection.artifacts)).entries;
}

/**
 * Startup-only Include overrides for the Host (Cordis) loader:
 * - a row whose Profile composition entry is disabled or skipped is switched off. This is what makes an
 *   `invocationPatch` `disable` (for example the english-learning switch) stop the loader from mounting the plugin;
 *   the composition alone only records the decision.
 * - a row the selection's `hostPatch` switched off or removed is switched off.
 * - a row the selection replaced is switched off, and a row `custom-<id>` that loads the artifact's module by `file:`
 *   URL is inserted, with the artifact manifest's injects. `bootDshCordis` checks the URL against the selection's
 *   artifacts again, and verifies them, before loading.
 */
export function hostTransportPatches(composition: ResolvedComposition, selection?: HostSelection): CordisTransportPatch[] {
  const table = new Map(hostLoaderTable(selection).map(entry => [entry.entryId, entry]));
  const byId = new Map((selection?.artifacts ?? []).map(artifact => [artifact.artifactId, artifact]));
  const disabled: CordisTransportPatch[] = [];
  const inserted: { id: string; name: string; inject: string[] }[] = [];
  for (const item of PLUGIN_CATALOG.filter(item => item.loaders.includes("host"))) {
    const composed = composition.entries.find(entry => entry.pluginId === item.manifest.pluginId && entry.entryId === item.manifest.behaviors[0]?.entryId);
    const switchedOff = composed !== undefined && (!composed.enabled || composed.state === "skipped");
    const row = table.get(item.id);
    const replaced = row?.artifactId !== undefined;
    if (switchedOff || row === undefined || !row.enabled || replaced) disabled.push({ id: item.id, disabled: true });
    if (switchedOff || row === undefined || !row.enabled || !replaced) continue;
    const artifact = byId.get(row.artifactId!);
    if (artifact === undefined) throw new Error(`Host entry ${item.id} is replaced by artifact ${row.artifactId}, but that artifact was not loaded for this startup.`);
    if (!row.module.startsWith("./")) throw new Error(`Host entry ${item.id}: artifact ${row.artifactId} module "${row.module}" must be a ./ path inside the artifact.`);
    inserted.push({ id: customLoaderRowId(item.id), name: pathToFileURL(join(artifact.root, row.module.slice(2))).href, inject: [...row.injects] });
  }
  return inserted.length === 0 ? disabled : [...disabled, { insert: inserted }];
}

// Admit the pure Context codecs on the Host; behavior lives only in the Harness.
const contextManifest = pluginCatalogEntry("context-engine")!.manifest;
const contextCodecManifest: PluginManifest = Object.freeze({ ...contextManifest, behaviors: [], contributions: { services: [], events: contextManifest.contributions.events, contributions: [] } });
const baseBundle: Bundle = Object.freeze({ id: BASE_BUNDLE.id, version: BASE_BUNDLE.version, manifests: Object.freeze([coreManifest, contextCodecManifest, agentServiceManifest, ...PLUGIN_CATALOG.filter(entry => entry.admitOnHost === true).map(entry => entry.manifest)]), provenance: "builtin:actspace.base" });
const browserBundle: Bundle = Object.freeze({ id: "actspace.host.browser", version: "2.0.0", manifests: Object.freeze([pluginCatalogEntry("browser-tools")!.manifest]), provenance: "builtin:actspace.host.browser" });
const headlessBundle: Bundle = Object.freeze({ id: "actspace.headless", version: headlessManifest.version, manifests: Object.freeze([headlessManifest]), provenance: "@actspace/headless" });

const hostBundle: Bundle = Object.freeze({ id: "actspace.host", version: hostManifest.version, manifests: Object.freeze([hostManifest]), provenance: "@actspace/agent-host" });

const profileDefinitions: Readonly<Record<RuntimeProfileId, Profile>> = Object.freeze({
  [RUNTIME_PROFILE_IDS.host]: Object.freeze({ id: RUNTIME_PROFILE_IDS.host, runtimeContract: "actspace.runtime.v2", orderedBundleIds: Object.freeze([kernelBundle.id, baseBundle.id, hostBundle.id]) }),
  [RUNTIME_PROFILE_IDS.headless]: Object.freeze({ id: RUNTIME_PROFILE_IDS.headless, runtimeContract: "actspace.runtime.v2", orderedBundleIds: Object.freeze([kernelBundle.id, baseBundle.id, headlessBundle.id]) }),
  // Desktop's application Bundle is supplied by @actspace/desktop-app in the
  // Desktop migration phase. Keeping the Profile identity here prevents the
  // Host from falling back to the old `actspace.default` composition.
  [RUNTIME_PROFILE_IDS.desktop]: Object.freeze({ id: RUNTIME_PROFILE_IDS.desktop, runtimeContract: "actspace.runtime.v2", orderedBundleIds: Object.freeze([kernelBundle.id, baseBundle.id]) }),
});

/**
 * The checked-in Cordis transport is intentionally represented as immutable
 * metadata too. Boot verifies the file-backed Include against this list so a
 * hand-edited cordis.yml cannot silently diverge from the resolved Composer.
 */
export const TRUSTED_LOADER_ENTRIES = Object.freeze(PLUGIN_CATALOG.filter(entry => entry.loaders.includes("host")).map(entry =>
  Object.freeze({ id: entry.id, name: entry.module, inject: [...(entry.manifest.behaviors[0]?.injects ?? [])] as string[] }),
));

export function resolveRuntimeProfile(profileId: RuntimeProfileId): Profile {
  const profile = profileDefinitions[profileId];
  if (profile === undefined) throw new Error(`Unknown ActSpace runtime profile: ${profileId}`);
  return profile;
}

export function createProfileComposition(profileId: RuntimeProfileId, host: RuntimeHostDescriptor, options: {
  readonly plugins?: readonly PluginManifest[];
  readonly homePatch?: Patch;
  readonly invocationPatch?: Patch;
  /** Application Bundle supplied by a concrete frontend package. */
  readonly appBundle?: Bundle;
} = {}): ResolvedComposition {
  const profile = resolveRuntimeProfile(profileId);
  const pluginBundles = (options.plugins ?? []).map((manifest): Bundle => Object.freeze({
    id: `plugin:${manifest.pluginId}`,
    version: manifest.version,
    manifests: Object.freeze([manifest]),
    provenance: manifest.source.reference,
  }));
  const appBundle = options.appBundle;
  const orderedBundleIds = [
    ...profile.orderedBundleIds,
    ...(appBundle === undefined ? [] : [appBundle.id]),
    ...pluginBundles.map((bundle) => bundle.id),
  ];
  const runtimeProfile: Profile = Object.freeze({ ...profile, orderedBundleIds: Object.freeze(orderedBundleIds) });
  const bundles = [kernelBundle, baseBundle, ...(profileId === RUNTIME_PROFILE_IDS.headless ? [headlessBundle] : []), ...(profileId === RUNTIME_PROFILE_IDS.host ? [hostBundle] : []), ...(appBundle === undefined ? [] : [appBundle]), ...pluginBundles];
  return composeRuntime({ profile: runtimeProfile, bundles, hostBundle: browserBundle, homePatch: options.homePatch, invocationPatch: options.invocationPatch, hostCapabilities: host.capabilityCeiling, loaderConfig: { profileId: runtimeProfile.id, entries: TRUSTED_LOADER_ENTRIES } });
}
