import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { artifactHash } from "@actspace/cordis-adapter";
import { readApprovedState, writeApprovedState, type StartupSelection } from "@actspace/boot";
import type { Patch } from "@actspace/bundle";
import { afterEach, describe, expect, it } from "vitest";
import { buildBundle, hostDigest } from "../build.js";
import { refreshSelection } from "../refresh.js";
import { cleanTempDirs, copiedReadFile, sharedModules, tempDir, TYPES_ROOT } from "./fixtures.js";

afterEach(cleanTempDirs);

const patchFor = (artifactId: string): Patch => ({ id: "custom-bundles", provenance: "harness-repo", operations: [{ id: "my-read#1", kind: "replace", target: "tools.filesystem-read", artifactId, manifestEntryId: "custom.my-read.filesystem-read" }] });
const selectionFor = (artifactId: string, digest: string): StartupSelection => ({ commit: "c1", hostDigest: digest, bundles: { "my-read": artifactId }, hostEntries: [], harnessPatch: patchFor(artifactId) });

/**
 * The copied read-file bundle built against the app before an upgrade. The upgrade changed the bytes
 * of `@actspace/shared` (a copy with one more line stands in for the new file).
 */
async function builtBeforeUpgrade() {
  const { bundleRoot } = await copiedReadFile();
  const artifactRoot = await tempDir();
  const dataRoot = await tempDir();
  const before = await sharedModules();
  const original = before.find((item) => item.specifier === "@actspace/shared")!;
  const upgraded = join(await tempDir(), "shared.js");
  await writeFile(upgraded, `${await readFile(fileURLToPath(original.url), "utf8")}\n// upgraded\n`);
  const replacement = { ...original, url: pathToFileURL(upgraded).href, integrity: artifactHash(await readFile(upgraded)) };
  const now = before.map((item) => (item === original ? replacement : item));
  const built = await buildBundle({ bundleRoot, sharedModules: before, artifactRoot });
  if (!built.ok) throw new Error(JSON.stringify(built.failures));
  return { bundleRoot, artifactRoot, dataRoot, now, before, built };
}

describe("refreshSelection", () => {
  it("leaves a selection built against the running app alone", async () => {
    const { bundleRoot } = await copiedReadFile();
    const artifactRoot = await tempDir();
    const dataRoot = await tempDir();
    const now = await sharedModules();
    const built = await buildBundle({ bundleRoot, sharedModules: now, artifactRoot });
    if (!built.ok) throw new Error(JSON.stringify(built.failures));
    const launch = { level: "approved" as const, selection: selectionFor(built.artifact.artifactId, hostDigest(now)) };
    const result = await refreshSelection({ dataRoot, artifactRoot, sharedModules: now, typesRoot: TYPES_ROOT, launch });
    expect(result).toEqual({ launch, rebuilt: [] });
  });

  it("rebuilds after an upgrade, swaps the artifact id in the patch and writes it back", async () => {
    const { artifactRoot, dataRoot, now, before, built } = await builtBeforeUpgrade();
    const old = built.artifact.artifactId;
    const selection = selectionFor(old, hostDigest(before));
    await writeApprovedState(dataRoot, { schemaVersion: 1, approved: selection, lastGood: selection, fallbacks: [] });
    const result = await refreshSelection({ dataRoot, artifactRoot, sharedModules: now, typesRoot: TYPES_ROOT, launch: { level: "approved", selection } });
    expect(result.rebuilt).toEqual(["my-read"]);
    const fresh = result.launch.selection!.bundles["my-read"]!;
    expect(fresh).not.toBe(old);
    expect(result.launch.skip).toBeUndefined();
    expect(result.launch.selection).toMatchObject({ hostDigest: hostDigest(now), harnessPatch: { operations: [{ artifactId: fresh }] } });
    expect(JSON.parse(await readFile(join(artifactRoot, fresh, "build.json"), "utf8"))).toMatchObject({ hostDigest: hostDigest(now) });
    const state = await readApprovedState(dataRoot);
    expect(state.approved).toEqual(result.launch.selection);
    expect(state.lastGood?.bundles["my-read"]).toBe(fresh);
  });

  it("skips a bundle whose stored source no longer checks, naming file and line, and keeps the state", async () => {
    const { artifactRoot, dataRoot, now, before, built } = await builtBeforeUpgrade();
    const stored = join(built.artifact.root, "source/plugins/filesystem-read/src/line-range.ts");
    await writeFile(stored, `import { noSuchExport } from "@actspace/tool-runtime";\nvoid noSuchExport;\n${await readFile(stored, "utf8")}`);
    const selection = selectionFor(built.artifact.artifactId, hostDigest(before));
    await writeApprovedState(dataRoot, { schemaVersion: 1, approved: selection, fallbacks: [] });
    const result = await refreshSelection({ dataRoot, artifactRoot, sharedModules: now, typesRoot: TYPES_ROOT, launch: { level: "approved", selection } });
    expect(result.rebuilt).toEqual([]);
    expect(result.launch.skip).toEqual([{ bundle: "my-read", message: expect.stringContaining("bundles/my-read/plugins/filesystem-read/src/line-range.ts:1") }]);
    expect(result.launch.selection).toEqual(selection);
    expect((await readApprovedState(dataRoot)).approved).toEqual(selection);
  });

  it("skips a bundle whose artifact is gone", async () => {
    const { artifactRoot, dataRoot, now, before, built } = await builtBeforeUpgrade();
    await rm(built.artifact.root, { recursive: true, force: true });
    const selection = selectionFor(built.artifact.artifactId, hostDigest(before));
    const result = await refreshSelection({ dataRoot, artifactRoot, sharedModules: now, typesRoot: TYPES_ROOT, launch: { level: "approved", selection } });
    expect(result.launch.skip).toEqual([{ bundle: "my-read", message: expect.stringContaining(built.artifact.artifactId) }]);
  });
});
