import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StartupSelection } from "@actspace/boot";
import type { CompositionEntry, Patch, PatchOperation } from "@actspace/bundle";
import { createCordisRoot, entryId, pluginId, publishPluginArtifact, serviceId, type CordisRootHandle, type PluginArtifact } from "@actspace/cordis-adapter";
import { composeRuntime } from "@actspace/composition";
import { HarnessControl } from "../service.js";
import type { HarnessControlOptions } from "../contracts.js";

const roots: string[] = [];
const contexts: CordisRootHandle[] = [];
const controls: HarnessControl[] = [];
/** Call from `afterEach`. */
export async function cleanup(): Promise<void> {
  for (const control of controls.splice(0)) await control.close();
  for (const context of contexts.splice(0)) await context.dispose();
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
}

type PluginSource = { id: string; service: string; failApply?: boolean; readConfig?: boolean; source?: { kind: "builtin" | "evolved"; reference: string } };

async function publish(path: string, artifactRoot: string, plugin: PluginSource & { entry: string }): Promise<PluginArtifact> {
  const sourceRoot = join(path, `src-${plugin.id}`);
  await mkdir(sourceRoot, { recursive: true });
  await writeFile(join(sourceRoot, "plugin.js"), `export function apply(ctx, config) { ${plugin.failApply ? `throw new Error('${plugin.id} apply failed');` : ""} ctx.provide('${plugin.service}', { read: () => ${plugin.readConfig ? 'config' : JSON.stringify(plugin.id)} }); }`);
  if (plugin.readConfig) await writeFile(join(sourceRoot, "validate.js"), "export const validate = value => value && Array.isArray(value.bundles);\n");
  return publishPluginArtifact({ sourceRoot, artifactRoot, files: ["plugin.js", ...(plugin.readConfig ? ["validate.js"] : [])], plugin: {
    schemaVersion: 1, pluginId: pluginId(plugin.id), version: "1", name: plugin.id, runtimeContract: "actspace.runtime.v2", source: plugin.source ?? { kind: "builtin", reference: plugin.id }, codecs: [],
    behaviors: [{ entryId: entryId(plugin.entry), module: "./plugin.js", required: true, enabled: true, config: {}, host: { required: [], optional: [] }, frontend: null, provides: [serviceId(plugin.service)], injects: [], contracts: { ...(plugin.readConfig ? { configValidator: "./validate.js" } : {}), services: { provides: [{ id: plugin.service, version: 1 }], requires: [] }, events: { provides: [], requires: [] } } }],
    contributions: { services: [plugin.service], events: [], contributions: [] },
  } });
}

/** A built-in Harness with one plugin (`base` providing `reader`) and a factory for custom bundles. */
export async function harness(withContextFiles = false) {
  const path = await mkdtemp(join(tmpdir(), "control-startup-"));
  roots.push(path);
  const ctx = await createCordisRoot();
  contexts.push(ctx);
  const artifactRoot = join(path, "artifacts");
  const base = await publish(path, artifactRoot, { id: "base", entry: "base", service: "reader" });
  const artifacts = [base, ...(withContextFiles ? [await publish(path, artifactRoot, { id: "context-files", entry: "context-files", service: "context.config", readConfig: true })] : [])];
  const composition = composeRuntime({ profile: { id: "main", runtimeContract: "actspace.runtime.v2", orderedBundleIds: ["builtin"] }, bundles: [{ id: "builtin", version: "1", provenance: "test", manifests: artifacts.map(artifact => artifact.manifest.plugin) }], hostCapabilities: [] });
  const options: HarnessControlOptions = {
    context: ctx.context, dataRoot: path, artifactRoot, runtimeId: "test",
    compatibility: { services: [], events: [], sharedModules: [], codecArtifacts: [] }, sharedServices: [],
    builtin: async () => ({ composition, artifacts: new Map(artifacts.map(artifact => [artifact.manifest.plugin.pluginId, artifact])), sharedServices: [] }),
  };

  /** Bundle `name` with one plugin inserted as `<name>-tools`, providing service `svc.<name>`. */
  async function bundle(name: string, failApply = false) {
    const artifact = await publish(path, artifactRoot, { id: `custom.${name}`, entry: `custom.${name}.tools`, service: `svc.${name}`, failApply, source: { kind: "evolved", reference: `custom:${name}` } });
    const operation: PatchOperation = { id: `${name}#1`, kind: "insert", entry: { entryId: `${name}-tools`, artifactId: artifact.artifactId, manifestEntryId: `custom.${name}.tools` } as CompositionEntry };
    return { name, artifact, operation };
  }
  function selection(bundles: Awaited<ReturnType<typeof bundle>>[], extra: PatchOperation[] = [], commit = "c1"): StartupSelection {
    const harnessPatch: Patch = { id: "custom-bundles", provenance: "harness-repo", operations: [...bundles.map((item) => item.operation), ...extra] };
    return { commit, hostDigest: "h", bundles: Object.fromEntries(bundles.map((item) => [item.name, item.artifact.artifactId])), hostEntries: [], harnessPatch };
  }
  async function start(launch?: HarnessControlOptions["launch"], extra: Partial<HarnessControlOptions> = {}) {
    const control = new HarnessControl({ ...options, ...(launch ? { launch } : {}), ...extra });
    controls.push(control);
    await control.initialize();
    return control;
  }
  /** Services visible through a fresh lease on `harnessId`. */
  async function services(control: HarnessControl, names: string[], harnessId = "main"): Promise<Record<string, string | undefined>> {
    const lease = await control.acquire(harnessId);
    try { return Object.fromEntries(names.map((name) => [name, lease.getService<{ read(): string }>(name)?.read()])); }
    finally { await lease.release(); }
  }
  return { path, options, bundle, selection, start, services };
}
