import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approvedStatePath, readApprovedState, writeApprovedState, type ApprovedState } from "../src/index.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function dataRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "actspace-approved-"));
  roots.push(root);
  return root;
}

const selection = { commit: "abc123", hostDigest: "d1", bundles: { weather: "artifact-1" }, hostEntries: [] };

describe("ApprovedState", () => {
  it("reads an empty state when the file does not exist", async () => {
    expect(await readApprovedState(await dataRoot())).toEqual({ schemaVersion: 1, fallbacks: [] });
  });

  it("reads back what was written", async () => {
    const root = await dataRoot();
    const state: ApprovedState = {
      schemaVersion: 1,
      approved: selection,
      lastGood: { ...selection, commit: "old" },
      pending: { ...selection, commit: "next", hostEntries: ["side-chat"], edit: "fix-side-chat" },
      trying: { commit: "next", startedAt: "2026-11-29T00:00:00.000Z" },
      fallbacks: [{ at: "2026-11-29T00:00:00.000Z", scope: "bundle", bundle: "weather", commit: "abc123", failure: { message: "boom", pluginId: "custom.weather.weather-tools" } }],
    };
    await writeApprovedState(root, state);
    expect(await readApprovedState(root)).toEqual(state);
  });

  it("keeps only the latest 20 fallback records", async () => {
    const root = await dataRoot();
    const fallbacks = Array.from({ length: 25 }, (_, index) => ({ at: String(index), scope: "harness" as const, commit: "c", failure: { message: `m${index}` } }));
    await writeApprovedState(root, { schemaVersion: 1, fallbacks });
    const read = await readApprovedState(root);
    expect(read.fallbacks).toHaveLength(20);
    expect(read.fallbacks[0]!.at).toBe("5");
  });

  it("never leaves half a file: a failed write keeps the previous state and no temporary file", async () => {
    const root = await dataRoot();
    await writeApprovedState(root, { schemaVersion: 1, approved: selection, fallbacks: [] });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await expect(writeApprovedState(root, { schemaVersion: 1, approved: { ...selection, bundles: circular as Record<string, string> }, fallbacks: [] })).rejects.toThrow();
    expect(await readApprovedState(root)).toEqual({ schemaVersion: 1, approved: selection, fallbacks: [] });
    expect((await readdir(join(root, "harness", "state"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("ignores a stray temporary file left by a process that died before rename", async () => {
    const root = await dataRoot();
    await writeApprovedState(root, { schemaVersion: 1, approved: selection, fallbacks: [] });
    await writeFile(`${approvedStatePath(root)}.999.1.tmp`, "{\"schemaVersion\":1,\"approved\":", "utf8");
    expect((await readApprovedState(root)).approved).toEqual(selection);
    expect(JSON.parse(await readFile(approvedStatePath(root), "utf8")).approved).toEqual(selection);
  });

  it("rejects a malformed file with its path", async () => {
    const root = await dataRoot();
    await writeApprovedState(root, { schemaVersion: 1, fallbacks: [] });
    await writeFile(approvedStatePath(root), "{ not json", "utf8");
    await expect(readApprovedState(root)).rejects.toThrow(approvedStatePath(root));
  });
});
