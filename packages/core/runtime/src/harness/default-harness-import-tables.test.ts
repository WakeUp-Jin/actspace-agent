import { artifactHash, scanModuleImports, verifyPluginArtifact, type ModuleImports } from "@actspace/cordis-adapter";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, expect, it, vi } from "vitest";
import { prepareDefaultHarnessArtifact } from "./default-harness.js";
import { runtimeInstallation } from "./plugin-paths.js";

// Every parse goes through TypeScript's createSourceFile, so counting its calls counts parses wherever they are made.
const compiler = vi.hoisted(() => ({ parses: 0 }));
vi.mock("typescript", async importOriginal => {
  const { default: ts } = await importOriginal<{ default: typeof import("typescript") }>();
  return { default: Object.create(ts, { createSourceFile: { value: (...args: Parameters<typeof ts.createSourceFile>) => { compiler.parses += 1; return ts.createSourceFile(...args); } } }) };
});
beforeEach(() => { compiler.parses = 0; });

it("publishes and admits the default Harness without parsing a module", async () => {
  // The Host does this on every start. The build lists each module's imports in `files.json`. A module is parsed on
  // every start if it is published without its table, or if it imports a Host module and its table is not
  // `wellFormed`. The first parse loads TypeScript (8.7 MB, about 0.3 s).
  const artifactRoot = await mkdtemp(join(tmpdir(), "actspace-import-tables-"));
  try {
    const request = await prepareDefaultHarnessArtifact({ artifactRoot, sourceRoot: runtimeInstallation().defaultHarnessRoot, resolveModule: runtimeInstallation().resolveModule, hostCapabilities: ["process"] });
    for (const artifact of request.artifacts.values()) await verifyPluginArtifact(artifact);
    expect(request.artifacts.size).toBeGreaterThan(1);
    expect(compiler.parses).toBe(0);
  } finally { await rm(artifactRoot, { recursive: true, force: true }); }
}, 60_000);

it("builds for every module the table that parsing it gives", async () => {
  // A table decides which imports the artifact rules check, so it has to list exactly what the module imports.
  const root = fileURLToPath(new URL("../../dist/default-harness/", import.meta.url));
  const inventory = JSON.parse(await readFile(join(root, "files.json"), "utf8")) as { kernel: string[]; plugins: Record<string, string[]>; moduleImports: Record<string, ModuleImports> };
  const files = [...inventory.kernel, ...Object.entries(inventory.plugins).flatMap(([id, list]) => list.map(file => join("plugins", id, file)))];
  const hashes = new Set<string>();
  for (const file of files) {
    const bytes = await readFile(join(root, file));
    const integrity = artifactHash(bytes);
    hashes.add(integrity);
    expect(inventory.moduleImports[integrity], file).toEqual(await scanModuleImports(bytes.toString("utf8")));
  }
  expect(files.length).toBeGreaterThan(1);
  expect(Object.keys(inventory.moduleImports).sort()).toEqual([...hashes].sort());
}, 60_000);
