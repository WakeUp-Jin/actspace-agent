import { isAbsolute, join } from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { JsonValue } from "@actspace/cordis-adapter";
import type { ResolvedComposition } from "@actspace/composition";
import { cleanupFailedStartup, createCordisRoot, mountCordisConfig, verifyPluginArtifact, type CordisContext, type CordisTransportPatch, type CordisLifecycleProbe, type CordisRootHandle, type PluginArtifact } from "@actspace/cordis-adapter";

export type DshCordisBootOptions = {
  readonly configPath: string;
  readonly binName?: string;
  readonly createRoot?: () => Promise<CordisRootHandle>;
  readonly prepare?: (context: CordisContext) => Promise<void> | void;
  /** Services that must be visible after Loader settlement before publication. */
  readonly requiredServices?: readonly string[];
  /** Resolved Composer facts used to verify the file-backed transport. */
  readonly composition?: ResolvedComposition;
  /** Startup-only Include overrides; production changes require a new Runtime. */
  readonly transportPatches?: readonly CordisTransportPatch[];
  /** The selection's artifacts. An inserted loader row must point at a module file of one of them. */
  readonly artifacts?: readonly PluginArtifact[];
};

export type DshCordisBoot = {
  readonly context: CordisContext;
  readonly root: CordisRootHandle;
  readonly configPath: string;
  readonly dispose: () => Promise<CordisLifecycleProbe>;
};

/**
 * Boot one trusted, file-backed Cordis tree and return only after Loader
 * settlement. Preparation runs after the root Loader is installed but before
 * the Include mounts `cordis.yml`, matching DSH's host/config boundary.
 */
export async function bootDshCordis(options: DshCordisBootOptions): Promise<DshCordisBoot> {
  const binName = options.binName ?? "actspace";
  if (!isAbsolute(options.configPath)) throw new Error(`${binName}: Cordis config path must be absolute: ${options.configPath}`);
  const root = await (options.createRoot ?? createCordisRoot)();
  try {
    if (options.composition !== undefined) await assertLoaderTransport(options.configPath, options.composition.loaderConfig);
    await assertTransportPatches(options.configPath, options.transportPatches ?? [], options.artifacts ?? []);
    await options.prepare?.(root.context);
    await mountCordisConfig(root, options.configPath, "include", options.transportPatches);
    const settlement = await root.awaitSettlement();
    if (!settlement.settled) throw new Error(`${binName}: Cordis settlement pending: ${settlement.pendingServices.join(", ")}`);
    const missing = (options.requiredServices ?? []).filter((serviceId) => root.getService(serviceId) === undefined);
    if (missing.length > 0) throw new Error(`${binName}: required Cordis services are missing: ${missing.join(", ")}`);
    return Object.freeze({
      context: root.context,
      root,
      configPath: options.configPath,
      dispose: () => root.dispose(),
    });
  } catch (cause) {
    await cleanupFailedStartup(cause, [() => root.dispose()]);
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`${binName}: Cordis startup failed: ${detail}`, { cause });
  }
}

/** Fail closed when the checked-in Include transport diverges from Composer. */
export async function assertLoaderTransport(configPath: string, loaderConfig: JsonValue | undefined): Promise<void> {
  if (loaderConfig === undefined || loaderConfig === null || typeof loaderConfig !== "object" || Array.isArray(loaderConfig)) return;
  const expected = (loaderConfig as Record<string, JsonValue>).entries;
  if (!Array.isArray(expected)) return;
  // A generic Composer instance may only carry `{ id, config }` entries. The
  // file-backed DSH transport check applies when the resolved loader facts
  // explicitly carry the transport's `name` field.
  if (!expected.some((entry) => entry !== null && typeof entry === "object" && !Array.isArray(entry) && typeof (entry as Record<string, JsonValue>).name === "string")) return;
  const content = await readFile(configPath, "utf8");
  const actual: Array<{ id: string; name: string; inject: string[] }> = [];
  let current: { id?: string; name?: string; inject: string[] } | undefined;
  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.replace(/#.*/u, "").trim();
    const id = line.match(/^-\s+id:\s*["']?([^"']+?)["']?$/u)?.[1];
    if (id !== undefined) {
      if (current?.id !== undefined && current.name !== undefined) actual.push({ id: current.id, name: current.name, inject: current.inject });
      current = { id, inject: [] };
      continue;
    }
    if (current === undefined) continue;
    const name = line.match(/^name:\s*["']?([^"']+?)["']?$/u)?.[1];
    if (name !== undefined) { current.name = name; continue; }
    const inject = line.match(/^inject:\s*\[([^\]]*)\]$/u)?.[1];
    if (inject !== undefined) current.inject = inject.split(",").map((value) => value.trim().replace(/^["']|["']$/gu, "")).filter(Boolean);
  }
  if (current?.id !== undefined && current.name !== undefined) actual.push({ id: current.id, name: current.name, inject: current.inject });
  const normalize = (value: JsonValue): unknown => value;
  const expectedRows = expected.map((entry) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Composer loaderConfig entries must be objects.");
    const row = entry as Record<string, JsonValue>;
    return { id: String(row.id ?? ""), name: String(row.name ?? ""), inject: Array.isArray(row.inject) ? row.inject.map(String) : [] };
  });
  if (JSON.stringify(normalize(expectedRows as unknown as JsonValue)) !== JSON.stringify(actual)) {
    throw new Error(`Cordis transport config diverges from ResolvedComposition (expected ${expectedRows.length} entries, found ${actual.length}).`);
  }
}

/**
 * Startup overrides may only switch off rows of the checked-in file and insert rows whose module is a
 * file of a selection artifact that still verifies on disk (hashes, shared-module integrity).
 */
export async function assertTransportPatches(configPath: string, patches: readonly CordisTransportPatch[], artifacts: readonly PluginArtifact[]): Promise<void> {
  if (patches.length === 0) return;
  const rows = new Set([...(await readFile(configPath, "utf8")).matchAll(/^-\s+id:\s*["']?([^"'\s#]+)["']?/gmu)].map((match) => match[1]!));
  const modules = new Map<string, PluginArtifact>();
  for (const artifact of artifacts) {
    for (const file of artifact.manifest.files) if (/\.m?js$/u.test(file.path)) modules.set(pathToFileURL(join(artifact.root, file.path)).href, artifact);
  }
  const verified = new Set<string>();
  for (const patch of patches) {
    if (!("insert" in patch)) {
      if (!rows.has(patch.id)) throw new Error(`Cordis transport patch switches off "${patch.id}", which is not a row of ${configPath}.`);
      continue;
    }
    for (const row of patch.insert) {
      if (rows.has(row.id)) throw new Error(`Cordis transport insert "${row.id}" reuses the id of a row in ${configPath}; switch that row off and insert under a new id.`);
      const artifact = modules.get(row.name);
      if (artifact === undefined) throw new Error(`Cordis transport insert "${row.id}" loads ${row.name}, which is not a module file of any artifact in this selection (${artifacts.map((item) => item.artifactId).join(", ") || "none"}).`);
      if (!verified.has(artifact.artifactId)) {
        try { await verifyPluginArtifact(artifact); }
        catch (error) { throw new Error(`Cordis transport insert "${row.id}": artifact ${artifact.artifactId} failed verification: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
        verified.add(artifact.artifactId);
      }
      rows.add(row.id);
    }
  }
}
