import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { CompositionEntry } from "@actspace/bundle";
import { artifactHash, defineBuiltinPluginManifest, entryId, pluginId, serviceId, type PluginArtifact, type PluginBehaviorDescriptor, type PluginManifest, type SharedArtifactModule } from "@actspace/cordis-adapter";
import { copyBuiltin, ensureRepo, harnessPaths, type CheckCompositionInput } from "@actspace/harness-repo";

export const RUNTIME = fileURLToPath(new URL("../../../../core/runtime/", import.meta.url));
export const SOURCES_ROOT = join(RUNTIME, "dist/plugin-sources");
export const TYPES_ROOT = join(RUNTIME, "dist/plugin-types");
export function requireBuiltRuntime(): void {
  if (!existsSync(join(SOURCES_ROOT, "filesystem-read/source.json")) || !existsSync(join(TYPES_ROOT, "tsconfig.json"))) throw new Error(`${RUNTIME}dist 不完整：先运行 pnpm --filter @actspace/runtime build。`);
}

/** Specifiers of the generated shared-module list (T1.11). */
export async function sharedSpecifiers(): Promise<string[]> {
  const text = await readFile(join(RUNTIME, "src/harness/shared-modules.generated.ts"), "utf8");
  return [...text.matchAll(/specifier: "([^"]+)"/g)].map((match) => match[1]!);
}

/**
 * Resolves specifiers the way the Host does: to a file URL plus its hash. The few that only resolve
 * from another package (the list's `from`) are left out; the read-file copy does not use them.
 */
export async function sharedModules(specifiers?: readonly string[]): Promise<SharedArtifactModule[]> {
  const require = createRequire(join(RUNTIME, "package.json"));
  const out: SharedArtifactModule[] = [];
  for (const specifier of specifiers ?? (await sharedSpecifiers())) {
    let file: string;
    try { file = require.resolve(specifier); } catch { continue; }
    out.push({ specifier, url: pathToFileURL(file).href, integrity: artifactHash(await readFile(file)) });
  }
  return out;
}

export const FS_READ_MANIFEST: PluginManifest = defineBuiltinPluginManifest({
  display: { title: "读文件", description: "读取工作区里的文件", scope: "session", defaultEnabled: true, canDisable: false },
  pluginId: "actspace.filesystem-read", version: "2.0.0", name: "ActSpace Filesystem Read",
  entry: { entryId: "tools.filesystem-read", behavior: "./plugin.js" },
  host: { required: ["filesystem.read"], optional: [] }, frontend: null,
  injects: ["tools.runtime"], optionalInjects: ["actspace.host.filesystem"],
  contributions: { services: ["tools.filesystem-read"], tools: ["read_file", "list_directory", "present"], prompts: [], events: [] },
});

// ── A small built-in Harness: tools-runtime and the read-file plugin, as `prepareDefaultHarnessArtifact` would give. ──

type Row = { id: string; provides: string[]; injects: string[] };
function behavior(row: Row): PluginBehaviorDescriptor {
  return {
    entryId: entryId(row.id), module: `./${row.id}.js`, required: true, enabled: true, config: {}, host: { required: [], optional: [] }, frontend: null,
    provides: row.provides.map(serviceId), injects: row.injects.map(serviceId),
    contracts: { services: { provides: row.provides.map((id) => ({ id, version: 1 })), requires: row.injects.map((id) => ({ id, version: 1 })) }, events: { provides: [], requires: [] } },
  };
}
const ROWS: Row[] = [
  { id: "context-files", provides: [], injects: [] },
  { id: "tools-runtime", provides: ["tools.runtime"], injects: [] },
  { id: "filesystem-read", provides: ["tools.filesystem-read"], injects: ["tools.runtime"] },
];
const KERNEL: PluginManifest = {
  schemaVersion: 1, pluginId: pluginId("actspace.default-harness"), version: "1", name: "kernel", runtimeContract: "actspace.runtime.v2",
  source: { kind: "builtin", reference: "builtin:kernel" }, codecs: [], behaviors: ROWS.map(behavior),
  contributions: { services: ROWS.flatMap((row) => row.provides), events: [], contributions: [] },
};
function baseEntry(row: Row): CompositionEntry {
  return { entryId: row.id, artifactId: "sha256-kernel", pluginId: KERNEL.pluginId, pluginVersion: "1", module: `./${row.id}.js`, required: true, enabled: true, config: {}, requiredCapabilities: [], optionalCapabilities: [], provides: row.provides, injects: row.injects, frontendRequired: false, provenance: "builtin:kernel", state: "candidate" };
}
export const BASE: CheckCompositionInput["base"] = {
  composition: { schemaVersion: 1, profileId: "default", bundles: [], manifests: [KERNEL], entries: ROWS.map(baseEntry), patchResults: [], hostCapabilities: ["filesystem.read"], warnings: [], config: {}, digest: "base" },
  artifacts: [{ artifactId: "sha256-kernel", root: "", manifest: { schemaVersion: 1, plugin: KERNEL, files: [], sharedModules: [] } } satisfies PluginArtifact],
};
export const BUILTIN = { harness: ROWS.map((row) => row.id), host: [] };
export const NO_HOST: CheckCompositionInput["host"] = { services: [], events: [], sharedModules: [], codecArtifacts: [] };

const dirs: string[] = [];
export async function tempDir(prefix = "actspace-build-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
/** Call from `afterEach`. */
export async function cleanTempDirs(): Promise<void> {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
}

/** A worktree with the read-file plugin copied into bundle `my-read`. */
export async function copiedReadFile(): Promise<{ bundleRoot: string }> {
  requireBuiltRuntime();
  const dataRoot = await tempDir();
  const { repo } = await ensureRepo(dataRoot);
  await copyBuiltin({ worktree: repo, sourcesRoot: SOURCES_ROOT, pluginIds: ["filesystem-read"], bundle: "my-read", builtinManifests: new Map([["filesystem-read", FS_READ_MANIFEST]]) });
  return { bundleRoot: join(harnessPaths(dataRoot).repo, "bundles/my-read") };
}
