import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startEdit } from "../edits.js";
import { readRepoAt, readWorktree } from "../read.js";
import { commitWorktree } from "../submit.js";
import { cleanTempDirs, tempDir } from "./fixtures.js";

afterEach(cleanTempDirs);

const MANIFEST = (bundle: string, plugin: string, extra: Record<string, unknown> = {}) => `${JSON.stringify({
  id: `custom.${bundle}.${plugin}`, title: "天气", description: "查天气", host: { required: [], optional: [] }, injects: [],
  contributions: { services: [], tools: ["weather"], events: [] }, ...extra,
})}\n`;

/** A complete sample: one enabled bundle with an insert, one bundle folder left disabled. */
const SAMPLE: Record<string, string> = {
  "harness.yml": "bundles:\n  - weather\noverrides: []\n",
  "bundles/weather/package.json": '{ "name": "weather", "version": "0.1.0", "description": "天气工具", "type": "module" }\n',
  "bundles/weather/patch.yml": "- insert: { id: weather-tools, plugin: ./plugins/weather-tools }\n",
  "bundles/weather/plugins/weather-tools/manifest.json": MANIFEST("weather", "weather-tools"),
  "bundles/weather/plugins/weather-tools/plugin.ts": "export function apply() {}\n",
  "bundles/weather/plugins/weather-tools/lib/units.ts": "export const C = 1;\n",
  "bundles/weather/shared/util.ts": "export const x = 1;\n",
  "bundles/draft/package.json": '{ "name": "draft", "version": "0.1.0", "description": "草稿", "type": "module" }\n',
};

async function worktreeWith(files: Record<string, string>): Promise<{ home: string; dir: string; commit: () => Promise<string> }> {
  const home = await tempDir();
  const dataRoot = await tempDir("actspace-data-");
  const { record } = await startEdit(home, dataRoot, { name: "sample", purpose: "p", sessionId: "s" });
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(record.worktree, file)), { recursive: true });
    await writeFile(join(record.worktree, file), content);
  }
  return {
    home,
    dir: record.worktree,
    commit: async () => {
      const result = await commitWorktree(record, "sample");
      if (result.status !== "committed") throw new Error(`commit failed: ${result.status}`);
      return result.commit;
    },
  };
}

describe("readRepoAt / readWorktree", () => {
  it("parses a complete sample the same way from a commit and from disk", async () => {
    const { home, dir, commit } = await worktreeWith(SAMPLE);
    const fromDisk = await readWorktree(dir);
    const fromGit = await readRepoAt(home, await commit());
    expect(fromGit).toEqual(fromDisk);
    expect(fromDisk.ok).toBe(true);
    if (!fromDisk.ok) return;
    const { profile, bundles, disabledBundles } = fromDisk.value;
    expect(profile).toEqual({ bundles: ["weather"], overrides: [] });
    expect(disabledBundles).toEqual(["draft"]);
    const weather = bundles.get("weather");
    expect(weather?.package.name).toBe("weather");
    expect(weather?.files).toContain("shared/util.ts");
    expect(weather?.plugins.get("weather-tools")).toMatchObject({ dir: "weather-tools", entry: "plugin.ts", files: ["lib/units.ts", "manifest.json", "plugin.ts"] });
  });

  it("uses manifest.entry for a copied layout", async () => {
    const files = { ...SAMPLE };
    files["bundles/weather/plugins/weather-tools/manifest.json"] = MANIFEST("weather", "weather-tools", { entry: "src/plugin.ts" });
    delete files["bundles/weather/plugins/weather-tools/plugin.ts"];
    files["bundles/weather/plugins/weather-tools/src/plugin.ts"] = "export function apply() {}\n";
    const result = await readWorktree((await worktreeWith(files)).dir);
    expect(result.ok && result.value.bundles.get("weather")?.plugins.get("weather-tools")?.entry).toBe("src/plugin.ts");
  });

  it("fails when an enabled bundle does not exist", async () => {
    const result = await readWorktree((await worktreeWith({ ...SAMPLE, "harness.yml": "bundles: [weather, ghost]\noverrides: []\n" })).dir);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failures).toEqual([expect.objectContaining({ file: "harness.yml", message: expect.stringContaining("ghost") })]);
  });

  it("fails when a bundle has no patch.yml", async () => {
    const { dir } = await worktreeWith(SAMPLE);
    await rm(join(dir, "bundles/weather/patch.yml"));
    const result = await readWorktree(dir);
    expect(!result.ok && result.failures[0]?.file).toBe("bundles/weather/patch.yml");
  });

  it("fails when patch.yml points at a missing plugin folder", async () => {
    const result = await readWorktree((await worktreeWith({ ...SAMPLE, "bundles/weather/patch.yml": "- insert: { id: weather-tools, plugin: ./plugins/missing }\n" })).dir);
    expect(!result.ok && result.failures[0]?.message).toContain("./plugins/missing");
  });

  it("fails when the plugin folder has no manifest.json", async () => {
    const { dir } = await worktreeWith(SAMPLE);
    await rm(join(dir, "bundles/weather/plugins/weather-tools/manifest.json"));
    const result = await readWorktree(dir);
    expect(!result.ok && result.failures[0]?.file).toBe("bundles/weather/plugins/weather-tools/manifest.json");
  });

  it("fails when the entry file is missing", async () => {
    const { dir } = await worktreeWith(SAMPLE);
    await rm(join(dir, "bundles/weather/plugins/weather-tools/plugin.ts"));
    const result = await readWorktree(dir);
    expect(!result.ok && result.failures[0]?.message).toContain("plugin.ts");
  });

  it("passes on parse failures with file and line", async () => {
    const result = await readWorktree((await worktreeWith({ ...SAMPLE, "bundles/weather/package.json": '{ "name": "weather", "version": "0.1.0", "description": "x" }\n' })).dir);
    expect(!result.ok && result.failures[0]?.file).toBe("bundles/weather/package.json");
  });
});
