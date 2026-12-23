import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { artifactHash, publishPluginArtifact, entryId, pluginId, serviceId, type ModuleImports, type PluginBehaviorDescriptor, type PluginManifest, type SharedArtifactModule, type HarnessContract } from "@actspace/cordis-adapter";
import type { HarnessMountRequest } from "@actspace/boot";
import type { ResolvedComposition } from "@actspace/composition";
import { BASE_HARNESS_ID } from "@actspace/context-texts";

const loopEvents: readonly HarnessContract[] = [
  ...["agent/pre-step", "agent/request", "llm/stream", "agent/request-error"].map(id => ({ id, version: 1, mode: "waterfall" as const })),
  { id: "agent/turn-stopping", version: 1, mode: "serial" },
  ...["agent/session-start", "agent/status", "agent/error", "llm/chunk"].map(id => ({ id, version: 1, mode: "emit" as const })),
];
const toolEvents: readonly HarnessContract[] = [
  ...["tools/pre-execute", "tools/execute", "tools/post-execute"].map(id => ({ id, version: 1, mode: "waterfall" as const })),
  { id: "tools/result", version: 1, mode: "emit" },
];

import { DEFAULT_HARNESS_ENTRIES, DEFAULT_HARNESS_KERNEL_ID, type DefaultHarnessEntry } from "./default-harness-definition.js";
import { isHarnessToolPlugin, pluginCatalogEntry, type PluginCatalogEntry } from "../plugin-catalog.js";
import { SHARED_MODULES } from "./shared-modules.generated.js";

const rows: readonly DefaultHarnessEntry[] = DEFAULT_HARNESS_ENTRIES;

/**
 * `files.json` written by `scripts/build-default-harness.mjs`: the kernel closure plus one directory per tool plugin,
 * and the import table of every module in them by the file's hash, so publishing them parses nothing.
 */
type DefaultHarnessInventory = { readonly kernel: readonly string[]; readonly plugins: Readonly<Record<string, readonly string[]>>; readonly moduleImports: Readonly<Record<string, ModuleImports>> };

function parseInventory(value: unknown): DefaultHarnessInventory {
  const jsFiles = (files: unknown): files is readonly string[] => Array.isArray(files) && files.every(file => typeof file === "string" && file.endsWith(".js"));
  const importTable = (table: Partial<ModuleImports> | null): boolean => table !== null && typeof table === "object" && (table.rejected === undefined || typeof table.rejected === "string")
    && Array.isArray(table.imports) && table.imports.every(row => Array.isArray(row) && row.length === 3 && typeof row[0] === "string" && Number.isInteger(row[1]) && Number.isInteger(row[2]));
  const inventory = value as Partial<DefaultHarnessInventory> | null;
  if (inventory === null || typeof inventory !== "object" || !jsFiles(inventory.kernel) || inventory.plugins === null || typeof inventory.plugins !== "object" || !Object.values(inventory.plugins).every(jsFiles)
    || inventory.moduleImports === null || typeof inventory.moduleImports !== "object" || !Object.values(inventory.moduleImports).every(importTable)) {
    throw new Error("Invalid default Harness build inventory");
  }
  return inventory as DefaultHarnessInventory;
}

/** Host modules supply data contracts, persistence, and scope identity, not execution policy. */
const hostModules = ["@actspace/cordis-adapter", "@actspace/scope", "@actspace/shared", "@actspace/shared/host-protocol", "@actspace/shared/runtime-v2", "@actspace/session-journal", "@actspace/session-persistence", "@actspace/session-projection"];
export const DEFAULT_HARNESS_SHARED_SERVICES = Object.freeze([
  "actspace.host.llm", "actspace.host.prompt", "actspace.host.agent", "actspace.host.subagents", "actspace.host.background-tasks", "actspace.host.sandbox", "actspace.host.models", "actspace.host.session", "agent.registry", "actspace.host.context-texts", "session.runtime", "local.entrance", "space.roster", "space.service", "space.board", "im.subscription", "session.transcript", "stats.read-model", "llm.auxiliary-requests", "session.journal", "session.projection", "actspace.host.tools.browser", "actspace.host.tools.computer-use",
  // Capability grants: the Host hands over roots and hooks, the Harness plugins own the file and shell tools.
  "actspace.host.filesystem", "actspace.host.process", "actspace.host.tool-policy",
  ...["web-tools", "image-generation", "image-inspection", "deep-search", "document", "remote-hand"].map(id => `actspace.host.tools.${id}`),
  "actspace.host.space-remote",
]);
/**
 * `context.texts` is not in the shared list: every Harness provides its own table over `actspace.host.context-texts`, and the
 * Host row publishes a separate table for Host code (`agent-runtime` reads it by name; it loads after the `context-texts` row).
 * Services a Harness row set provides itself must never also be shared, or the Harness has two providers.
 */
function harnessProvidedServices(): ReadonlySet<string> {
  return new Set(rows.flatMap(([, provides]) => provides));
}
/** The shared services a Harness built from the current default rows takes from the Host. */
export function defaultHarnessSharedServices(): readonly string[] {
  const own = harnessProvidedServices();
  return Object.freeze(DEFAULT_HARNESS_SHARED_SERVICES.filter(name => !own.has(name)));
}

/** Entries whose behavior needs to know which Harness it belongs to; they get `harnessId` in their config. */
const PER_HARNESS_ENTRIES: readonly string[] = Object.freeze(["context-texts", "agent-factory", "todo-projection", "side-chat", "harness-engineer-prompt"]);

/** Shared services a Host may leave out; the Harness plugins that use them declare a fallback. */
export const OPTIONAL_HOST_SHARED_SERVICES: readonly string[] = Object.freeze(["local.entrance", "im.subscription", "session.transcript", "actspace.host.tools.browser", "actspace.host.tools.computer-use", "actspace.host.filesystem", "actspace.host.process", "actspace.host.tool-policy", "actspace.host.tools.deep-search", "actspace.host.tools.document", "actspace.host.tools.remote-hand", "actspace.host.space-remote"]);

/** Resolves a shared module specifier for the package that imports it (`RuntimeInstallation.resolveModule`). */
export type SharedModuleResolver = (specifier: string, from: string) => string;

async function sharedModule(resolve: SharedModuleResolver, specifier: string, from = "@actspace/runtime"): Promise<SharedArtifactModule> {
  const url = pathToFileURL(resolve(specifier, from)).href;
  return { specifier, url, integrity: artifactHash(await readFile(fileURLToPath(url))) };
}

/** Resolve trusted Host contracts without touching persisted executable artifacts. */
export async function defaultHarnessSharedModules(resolve: SharedModuleResolver): Promise<SharedArtifactModule[]> {
  return (await Promise.all(hostModules.map(specifier => sharedModule(resolve, specifier)))).sort((a, b) => a.specifier.localeCompare(b.specifier));
}

/**
 * Every module the Host shares with plugin artifacts (`shared-modules.generated.ts`, from `scripts/generate-shared-modules.mjs`):
 * what a copied built-in plugin may import from the Host instead of bundling. The kernel's own `hostModules` are a subset.
 */
export async function hostSharedModules(resolve: SharedModuleResolver): Promise<SharedArtifactModule[]> {
  return (await Promise.all(SHARED_MODULES.map(item => sharedModule(resolve, item.specifier, item.from)))).sort((a, b) => a.specifier.localeCompare(b.specifier));
}

/** The kernel artifact's own shared module specifiers, for tests that check them against the Host list. */
export const DEFAULT_HARNESS_HOST_MODULES: readonly string[] = Object.freeze([...hostModules]);

/** The manifest's `config` with the Host's settings for this entry on top. */
function entryConfig(defaults: PluginBehaviorDescriptor["config"] | undefined, settings: Readonly<Record<string, unknown>> | undefined): PluginBehaviorDescriptor["config"] {
  if (settings === undefined) return defaults ?? {};
  const base = defaults !== null && typeof defaults === "object" && !Array.isArray(defaults) ? defaults : {};
  return { ...base, ...settings } as PluginBehaviorDescriptor["config"];
}

export interface PrepareDefaultHarnessOptions {
  readonly artifactRoot: string;
  /** The built default Harness (`RuntimeInstallation.defaultHarnessRoot`). */
  readonly sourceRoot: string;
  readonly resolveModule: SharedModuleResolver;
  readonly disabledEntries?: readonly string[];
  /** Entry id -> settings over the manifest's `config` defaults. */
  readonly entryConfig?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly hostCapabilities: readonly string[];
  /** The Harness this artifact is for; entries in `PER_HARNESS_ENTRIES` keep their per-Harness state under it. Defaults to the base Harness. */
  readonly harnessId?: string;
}

/** The Harness-side behavior row for one catalog entry; `module` is where the build put it inside its artifact. */
function behaviorFor([name, provides, injects, optional = []]: DefaultHarnessEntry, module: string, options: PrepareDefaultHarnessOptions): PluginBehaviorDescriptor {
  const declared = pluginCatalogEntry(name)?.manifest.behaviors[0];
  return {
    entryId: entryId(name), module, required: true, enabled: !options.disabledEntries?.includes(name),
    config: entryConfig(declared?.config, PER_HARNESS_ENTRIES.includes(name) ? { ...options.entryConfig?.[name], harnessId: options.harnessId ?? BASE_HARNESS_ID } : options.entryConfig?.[name]),
    host: { required: [], optional: [] }, frontend: null,
    provides: provides.map(serviceId), injects: injects.map(serviceId), ...(optional.length ? { optionalInjects: optional.map(o => serviceId(o.id)) } : {}),
    contracts: {
      ...(declared?.contracts?.configValidator ? { configValidator: module.replace(/\.js$/, "-validate.js") } : {}),
      services: { provides: provides.map(id => ({ id, version: 1 })), requires: [...injects.map(id => ({ id, version: 1 })), ...optional.map(o => ({ id: o.id, version: 1, optional: true, fallback: o.fallback }))] },
      events: { provides: name === "agent-factory" ? loopEvents : name === "tools-runtime" ? toolEvents : [], requires: [] },
    },
  };
}

/** A tool plugin keeps its catalog identity (plugin id, version, source, display) so a patch can address that plugin alone. */
function toolPluginManifest(entry: PluginCatalogEntry, behavior: PluginBehaviorDescriptor): PluginManifest {
  const { manifest } = entry;
  return {
    schemaVersion: 1, pluginId: manifest.pluginId, version: manifest.version, name: manifest.name, runtimeContract: "actspace.runtime.v2",
    source: manifest.source, codecs: [], behaviors: [behavior],
    contributions: { services: [...behavior.provides ?? []], events: [], contributions: [...manifest.contributions.contributions], ...(manifest.contributions.tools ? { tools: [...manifest.contributions.tools] } : {}) },
    ...(manifest.display ? { display: manifest.display } : {}),
  };
}

/**
 * Publish the build-produced closure; only supported default builtin implementation is admitted.
 * The kernel entries share one artifact (`DEFAULT_HARNESS_KERNEL_ID`); every tool plugin is its own artifact.
 */
export async function prepareDefaultHarnessArtifact(options: PrepareDefaultHarnessOptions): Promise<HarnessMountRequest> {
  const { sourceRoot } = options;
  const inventory = parseInventory(JSON.parse(await readFile(join(sourceRoot, "files.json"), "utf8")));
  const sharedModules = await defaultHarnessSharedModules(options.resolveModule);
  const kernelRows = rows.filter(([name]) => !isHarnessToolPlugin(pluginCatalogEntry(name)));
  const toolRows = rows.filter(([name]) => isHarnessToolPlugin(pluginCatalogEntry(name)));
  const kernel: PluginManifest = {
    schemaVersion: 1, pluginId: pluginId(DEFAULT_HARNESS_KERNEL_ID), version: "1", name: "Default built-in Harness", runtimeContract: "actspace.runtime.v2",
    source: { kind: "builtin", reference: `builtin:${DEFAULT_HARNESS_KERNEL_ID}` }, codecs: [],
    behaviors: kernelRows.map(row => behaviorFor(row, `./${row[0]}.js`, options)),
    contributions: { services: kernelRows.flatMap(([, provides]) => [...provides]), events: [], contributions: [] },
  };
  const published = [{ manifest: kernel, artifact: await publishPluginArtifact({ sourceRoot, artifactRoot: options.artifactRoot, plugin: kernel, files: inventory.kernel, sharedModules, moduleImports: inventory.moduleImports }) }];
  for (const row of toolRows) {
    const files = inventory.plugins[row[0]];
    if (files === undefined) throw new Error(`Default Harness build inventory has no artifact for tool plugin ${row[0]}; rebuild @actspace/runtime.`);
    const manifest = toolPluginManifest(pluginCatalogEntry(row[0])!, behaviorFor(row, "./plugin.js", options));
    published.push({ manifest, artifact: await publishPluginArtifact({ sourceRoot: join(sourceRoot, "plugins", row[0]), artifactRoot: options.artifactRoot, plugin: manifest, files, sharedModules, moduleImports: inventory.moduleImports }) });
  }
  const owner = new Map(published.flatMap(item => item.manifest.behaviors.map(behavior => [behavior.entryId as string, item] as const)));
  const composition: ResolvedComposition = {
    schemaVersion: 1, profileId: DEFAULT_HARNESS_KERNEL_ID, bundles: [], manifests: published.map(item => item.manifest),
    entries: rows.map(([name]) => {
      const { manifest, artifact } = owner.get(name)!;
      const row = manifest.behaviors.find(behavior => behavior.entryId === name)!;
      return { entryId: row.entryId, artifactId: artifact.artifactId, pluginId: manifest.pluginId, pluginVersion: manifest.version, module: row.module, required: row.required, enabled: row.enabled, config: row.config, requiredCapabilities: [], optionalCapabilities: [], provides: [...row.provides ?? []], injects: [...row.injects ?? []], ...(row.optionalInjects ? { optionalInjects: [...row.optionalInjects] } : {}), frontendRequired: false, provenance: manifest.source.reference, state: row.enabled ? "candidate" : "skipped" };
    }),
    patchResults: [], hostCapabilities: [...options.hostCapabilities], warnings: [], config: {},
    digest: artifactHash(JSON.stringify(published.map(item => item.artifact.artifactId))),
  };
  return { composition, artifacts: new Map(published.map(item => [item.manifest.pluginId, item.artifact])), sharedServices: defaultHarnessSharedServices() };
}
