import { createHash } from "node:crypto";
import { AgentScope, scopeContext } from "@actspace/scope";
import { discoverPluginCodecs, importArtifactModule, mountIsolatedCordisTree, verifyPluginArtifact, type CordisContext, type EventCodec, type HarnessMountObserver, type IsolatedCordisEntry, type IsolatedCordisTreeChange, type PluginArtifact } from "@actspace/cordis-adapter";
import type { ResolvedComposition } from "@actspace/composition";

export interface HarnessMountRequest {
  readonly hostContractDigest?: string;
  readonly composition: ResolvedComposition;
  readonly artifacts: ReadonlyMap<string, PluginArtifact>;
  readonly sharedServices: readonly string[];
}

export interface HarnessMount {
  readonly request: HarnessMountRequest;
  readonly executionDigest: string;
  readonly compositionDigest: string;
  readonly scope: AgentScope;
  readonly context: CordisContext;
  readonly codecs: readonly EventCodec[];
  getService<T>(name: string): T | undefined;
  /**
   * Changes the mounted tree to `request` in place: entries whose artifact, module, config or
   * dependencies changed are restarted, removed ones unloaded, new ones added; the rest keep
   * running. Codecs, shared services and the Host contract must stay the same (those need a new
   * mount). On failure the tree is back to the previous entries and the error is rethrown.
   * Calls must not overlap; callers serialize them.
   */
  update(request: HarnessMountRequest): Promise<void>;
  dispose(): Promise<void>;
}

type PreparedMount = {
  readonly composition: ResolvedComposition;
  readonly sharedServices: readonly string[];
  readonly codecs: readonly EventCodec[];
  readonly rows: readonly IsolatedCordisEntry[];
  readonly artifacts: ReadonlyMap<string, PluginArtifact>;
  /** Entry id → what decides whether it must restart. */
  readonly keys: ReadonlyMap<string, string>;
  readonly executionDigest: string;
};

/** Verify artifacts, admit all codecs, then import behavior and build the tree rows. */
async function prepareMount(request: HarnessMountRequest, observing: boolean): Promise<PreparedMount> {
  // Callers may retain mutable composition objects; preparation captures its own description.
  const composition = structuredClone(request.composition);
  const requestedArtifacts = structuredClone(request.artifacts);
  const sharedServices = [...request.sharedServices];
  const entries = composition.entries.filter(entry => entry.enabled && entry.state !== "skipped");
  const artifacts = new Map<string, PluginArtifact>();
  for (const id of new Set(entries.map(entry => entry.pluginId))) {
    const artifact = requestedArtifacts.get(id);
    if (!artifact) throw new Error(`Missing Harness artifact: ${id}`);
    const verified = await verifyPluginArtifact(artifact);
    if (verified.manifest.plugin.pluginId !== id) throw new Error(`Harness artifact identity mismatch: ${id}`);
    const declared = composition.manifests.find(manifest => manifest.pluginId === id);
    if (!declared || stable({ ...declared, source: { kind: declared.source.kind } }) !== stable({ ...verified.manifest.plugin, source: { kind: verified.manifest.plugin.source.kind } })) throw new Error(`Harness manifest differs from artifact: ${id}`);
    artifacts.set(id, verified);
  }
  // Context-only artifacts have no behavior entry, but remain part of admission, the pinned
  // selection and the execution digest. Pure context artifacts declare no behavior or codecs.
  const contextEntry = entries.find(entry => entry.entryId === "context-files");
  const contextConfig = contextEntry?.config as { bundles?: { artifactId: string }[] } | undefined;
  for (const row of contextConfig?.bundles ?? []) {
    const artifact = [...requestedArtifacts.values()].find(item => item.artifactId === row.artifactId);
    if (!artifact) throw new Error(`Missing context-files artifact: ${row.artifactId}`);
    if (!artifacts.has(artifact.manifest.plugin.pluginId)) artifacts.set(artifact.manifest.plugin.pluginId, await verifyPluginArtifact(artifact));
  }
  for (const entry of entries) {
    const selectedArtifact = artifacts.get(entry.pluginId)!;
    if (entry.artifactId && entry.artifactId !== selectedArtifact.artifactId) throw new Error(`Harness artifact differs from entry: ${entry.entryId}`);
    const manifest = selectedArtifact.manifest.plugin;
    const descriptor = manifest.behaviors.find(item => item.entryId === (entry.manifestEntryId ?? entry.entryId));
    if (!descriptor || descriptor.module !== entry.module || manifest.version !== entry.pluginVersion || stable(descriptor.provides ?? []) !== stable(entry.provides) || stable(descriptor.injects ?? []) !== stable(entry.injects) || stable(descriptor.optionalInjects ?? []) !== stable(entry.optionalInjects ?? [])) throw new Error(`Harness entry differs from manifest: ${entry.entryId}`);
    for (const capability of new Set([...descriptor.host.required, ...entry.requiredCapabilities])) {
      if (!composition.hostCapabilities.includes(capability)) throw new Error(`Missing Harness Host capability: ${entry.entryId}/${capability}`);
    }
  }
  const codecs = await discoverPluginCodecs([...artifacts.values()].map(a => a.manifest.plugin), async (specifier, manifest) => {
    const module = await importArtifactModule(artifacts.get(manifest.pluginId)!, specifier) as { codecs: readonly EventCodec[] };
    return module;
  });
  for (const codec of codecs) {
    if (typeof codec.validate !== "function" || !Number.isSafeInteger(codec.currentVersion) || codec.currentVersion < 1 || !["required", "ignorable"].includes(codec.criticality)) throw new Error(`Invalid Harness codec: ${codec.type}`);
  }
  // Every declared codec is required to be present even if its descriptor was empty at runtime.
  for (const artifact of artifacts.values()) for (const descriptor of artifact.manifest.plugin.codecs) for (const type of descriptor.eventTypes) {
    if (!codecs.some(codec => codec.type === type)) throw new Error(`Missing Harness codec: ${type}`);
  }
  const rows: IsolatedCordisEntry[] = [];
  const keys = new Map<string, string>();
  for (const entry of entries) {
    const artifact = artifacts.get(entry.pluginId)!;
    rows.push({ id: entry.entryId, module: await importArtifactModule(artifact, entry.module), config: entry.config, provides: entry.provides, injects: entry.injects, optionalInjects: entry.optionalInjects ?? [], ...(observing ? { origin: pluginOrigin(artifact.manifest.plugin.source) } : {}) });
    keys.set(entry.entryId, stable({ artifactId: artifact.artifactId, module: entry.module, config: entry.config, provides: entry.provides, injects: entry.injects, optionalInjects: entry.optionalInjects ?? [] }));
  }
  const executionDigest = createHash("sha256").update(stable({ hostContractDigest: request.hostContractDigest, composition: { profileId: composition.profileId, entries: composition.entries, hostCapabilities: composition.hostCapabilities }, artifacts: [...artifacts].map(([id, artifact]) => [id, artifact.artifactId]).sort(), sharedServices: [...sharedServices].sort() })).digest("hex");
  return { composition, artifacts, sharedServices, codecs, rows, keys, executionDigest };
}

/** Admit all codecs before importing behavior; mount a scoped tree under the existing Host. */
export async function mountHarness(parent: CordisContext, request: HarnessMountRequest, observer?: HarnessMountObserver): Promise<HarnessMount> {
  let prepared = await prepareMount(request, observer !== undefined);
  let currentRequest: HarnessMountRequest = { hostContractDigest: request.hostContractDigest, composition: prepared.composition, artifacts: prepared.artifacts, sharedServices: prepared.sharedServices };
  let hostContractDigest = request.hostContractDigest;
  const scope = new AgentScope("harness");
  try {
    const tree = await mountIsolatedCordisTree({ parent, entries: prepared.rows, sharedServices: prepared.sharedServices, decorate: ctx => scopeContext(ctx, scope.scopeKey, scope.disposer), ...(observer ? { observer } : {}) });
    let disposal: Promise<void> | undefined;
    const update = async (next: HarnessMountRequest): Promise<void> => {
      if (disposal) throw new Error("Harness mount is disposed");
      if (next.hostContractDigest !== hostContractDigest) throw new Error("In-place update cannot change the Host contract; mount a new Harness");
      const candidate = await prepareMount(next, observer !== undefined);
      if (stable([...candidate.sharedServices].sort()) !== stable([...prepared.sharedServices].sort())) throw new Error("In-place update cannot change shared services; mount a new Harness");
      if (stable(codecIdentity(candidate.codecs)) !== stable(codecIdentity(prepared.codecs))) throw new Error("In-place update cannot change event codecs; mount a new Harness");
      const changes: IsolatedCordisTreeChange[] = [];
      for (const row of candidate.rows) if (prepared.keys.get(row.id) !== candidate.keys.get(row.id)) changes.push({ id: row.id, next: row });
      for (const id of prepared.keys.keys()) if (!candidate.keys.has(id)) changes.push({ id });
      if (changes.length > 0) await tree.replace(changes);
      prepared = candidate;
      currentRequest = { hostContractDigest: next.hostContractDigest, composition: candidate.composition, artifacts: candidate.artifacts, sharedServices: candidate.sharedServices };
      hostContractDigest = next.hostContractDigest;
    };
    return Object.freeze({
      get request() { return currentRequest; },
      get executionDigest() { return prepared.executionDigest; },
      get compositionDigest() { return prepared.composition.digest; },
      get codecs() { return prepared.codecs; },
      scope, context: tree.context, getService: tree.getService, update,
      dispose: () => disposal ??= (async () => {
        const results = await Promise.allSettled([scope.dispose(), tree.dispose()]);
        const errors = results.filter((r): r is PromiseRejectedResult => r.status === "rejected").map(r => r.reason);
        if (errors.length) throw new AggregateError(errors, "Harness cleanup failed");
      })(),
    });
  } catch (error) {
    try { await scope.dispose(); } catch (cleanup) { throw new AggregateError([error, cleanup], "Harness preparation and scope cleanup failed"); }
    throw error;
  }
}
function codecIdentity(codecs: readonly EventCodec[]): [string, number][] {
  return codecs.map((codec): [string, number] => [codec.type, codec.currentVersion]).sort(([a], [b]) => a.localeCompare(b));
}
/** Evolved plugins are built Host-side with an `evolution:` reference; other builtin sources ship with the app, the rest are user-installed. */
function pluginOrigin(source: { readonly kind: string; readonly reference: string }): "builtin" | "user" | "evolved" {
  if (source.reference.startsWith("evolution:")) return "evolved";
  return source.kind === "builtin" ? "builtin" : "user";
}
function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).filter(key => record[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${stable(record[key])}`).join(",")}}`;
}
