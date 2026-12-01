import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineBuiltinPluginManifest, type PluginManifest } from "@actspace/cordis-adapter";

/** Built-in source copies produced by the runtime build (T1.12). */
export const SOURCES_ROOT = fileURLToPath(new URL("../../../../core/runtime/dist/plugin-sources", import.meta.url));

export function requireSources(): string {
  if (!existsSync(join(SOURCES_ROOT, "filesystem-read", "source.json"))) throw new Error(`${SOURCES_ROOT} 不存在：先运行 pnpm --filter @actspace/runtime build。`);
  return SOURCES_ROOT;
}

/** Same content as `packages/fs/tool-fs-read/src/manifest.ts`. */
export const FS_READ_MANIFEST: PluginManifest = defineBuiltinPluginManifest({
  display: { title: "读文件", description: "读取工作区里的文件", scope: "session", defaultEnabled: true, canDisable: false },
  pluginId: "actspace.filesystem-read", version: "2.0.0", name: "ActSpace Filesystem Read",
  entry: { entryId: "tools.filesystem-read", behavior: "./plugin.js" },
  host: { required: ["filesystem.read"], optional: [] }, frontend: null,
  injects: ["tools.runtime"],
  optionalInjects: ["actspace.host.filesystem"],
  contributions: { services: ["tools.filesystem-read"], tools: ["read_file", "list_directory", "present"], prompts: [], events: [] },
});

export const BUILTIN_MANIFESTS: ReadonlyMap<string, PluginManifest> = new Map([["filesystem-read", FS_READ_MANIFEST]]);

/** Temp directories removed by `cleanTempDirs` (call it from `afterEach`). */
const dirs: string[] = [];
export async function tempDir(prefix = "actspace-harness-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
export async function cleanTempDirs(): Promise<void> {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
}
