import { readFile, rm, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { copyBuiltin, isCopyBuiltinError, readSourceInfo } from "../copy-builtin.js";
import { ensureRepo, harnessPaths } from "../repo.js";
import { parseBundlePackage, parseManifest, parsePatch, parseProfile } from "../validate.js";
import { BUILTIN_MANIFESTS, cleanTempDirs, requireSources, tempDir } from "./fixtures.js";

afterEach(cleanTempDirs);

async function worktree(): Promise<string> {
  const home = await tempDir();
  await ensureRepo(home);
  return harnessPaths(home).repo;
}

describe("copyBuiltin", () => {
  it("copies the read-file plugin byte for byte and wires the bundle", async () => {
    const sourcesRoot = requireSources();
    const dir = await worktree();
    const result = await copyBuiltin({ worktree: dir, sourcesRoot, pluginIds: ["filesystem-read"], bundle: "my-read", builtinManifests: BUILTIN_MANIFESTS });
    const source = await readSourceInfo(sourcesRoot, "filesystem-read");
    const pluginDir = "bundles/my-read/plugins/filesystem-read";
    for (const file of source.files) {
      expect(result.copied).toContain(posix.join(pluginDir, file));
      expect(await readFile(join(dir, pluginDir, file))).toEqual(await readFile(join(sourcesRoot, "filesystem-read", file)));
    }
    expect(result.copied).toEqual(expect.arrayContaining([posix.join(pluginDir, "manifest.json"), "bundles/my-read/package.json", "bundles/my-read/patch.yml", "harness.yml"]));

    const manifest = parseManifest(await readFile(join(dir, pluginDir, "manifest.json"), "utf8"), "manifest.json", "my-read");
    expect(manifest).toEqual({ ok: true, value: {
      id: "custom.my-read.filesystem-read", title: "读文件", description: "读取工作区里的文件", entry: source.entry,
      host: { required: ["filesystem.read"], optional: [] }, injects: ["tools.runtime"], optionalInjects: ["actspace.host.filesystem"],
      contributions: { services: ["tools.filesystem-read"], tools: ["read_file", "list_directory", "present"], events: [] },
      copiedFrom: { plugin: "actspace.filesystem-read", version: "2.0.0" },
    } });
    const pkg = parseBundlePackage(await readFile(join(dir, "bundles/my-read/package.json"), "utf8"), "package.json", "my-read");
    expect(pkg.ok && pkg.value).toMatchObject({ name: "my-read", version: "0.1.0", type: "module" });
    const patch = parsePatch(await readFile(join(dir, "bundles/my-read/patch.yml"), "utf8"), "patch.yml");
    expect(patch).toEqual({ ok: true, value: [{ replace: { target: "filesystem-read", plugin: "./plugins/filesystem-read" } }] });
    const profile = parseProfile(await readFile(join(dir, "harness.yml"), "utf8"), "harness.yml");
    expect(profile).toEqual({ ok: true, value: { bundles: ["my-read"], overrides: [] } });
  });

  it("does not overwrite a copied plugin or repeat patch and profile lines", async () => {
    const sourcesRoot = requireSources();
    const dir = await worktree();
    const input = { worktree: dir, sourcesRoot, pluginIds: ["filesystem-read"], bundle: "my-read", builtinManifests: BUILTIN_MANIFESTS };
    await copyBuiltin(input);
    const edited = join(dir, "bundles/my-read/plugins/filesystem-read/src/plugin.ts");
    await writeFile(edited, "// changed\n");
    const patchBefore = await readFile(join(dir, "bundles/my-read/patch.yml"), "utf8");
    const profileBefore = await readFile(join(dir, "harness.yml"), "utf8");

    const again = await copyBuiltin(input);
    expect(again).toEqual({ copied: [], skipped: ["filesystem-read"] });
    expect(await readFile(edited, "utf8")).toBe("// changed\n");
    expect(await readFile(join(dir, "bundles/my-read/patch.yml"), "utf8")).toBe(patchBefore);
    expect(await readFile(join(dir, "harness.yml"), "utf8")).toBe(profileBefore);
    expect(patchBefore.match(/replace/g)).toHaveLength(1);
  });

  it("keeps existing patch operations and comments", async () => {
    const sourcesRoot = requireSources();
    const dir = await worktree();
    await copyBuiltin({ worktree: dir, sourcesRoot, pluginIds: ["filesystem-read"], bundle: "my-read", builtinManifests: BUILTIN_MANIFESTS });
    const patchFile = join(dir, "bundles/my-read/patch.yml");
    await writeFile(patchFile, "# keep me\n- disable: web-tools\n");
    await writeFile(join(dir, "harness.yml"), "# profile\nbundles:\n  - other\noverrides: []\n");
    await rm(join(dir, "bundles/my-read/plugins"), { recursive: true });
    await copyBuiltin({ worktree: dir, sourcesRoot, pluginIds: ["filesystem-read"], bundle: "my-read", builtinManifests: BUILTIN_MANIFESTS });
    const patch = await readFile(patchFile, "utf8");
    expect(patch).toContain("# keep me");
    expect(parsePatch(patch, "patch.yml")).toEqual({ ok: true, value: [{ disable: "web-tools" }, { replace: { target: "filesystem-read", plugin: "./plugins/filesystem-read" } }] });
    const profile = await readFile(join(dir, "harness.yml"), "utf8");
    expect(profile).toContain("# profile");
    expect(parseProfile(profile, "harness.yml")).toEqual({ ok: true, value: { bundles: ["other", "my-read"], overrides: [] } });
  });

  it("rejects an unknown id and lists every copyable id, writing nothing", async () => {
    const sourcesRoot = requireSources();
    const dir = await worktree();
    const error = await copyBuiltin({ worktree: dir, sourcesRoot, pluginIds: ["filesystem-read", "no-such-plugin"], bundle: "my-read", builtinManifests: BUILTIN_MANIFESTS }).catch((caught: unknown) => caught);
    expect(isCopyBuiltinError(error)).toBe(true);
    expect((error as Error).message).toContain("no-such-plugin");
    expect((error as Error).message).toContain("filesystem-read");
    expect(await readFile(join(dir, "harness.yml"), "utf8")).toBe("bundles: []\noverrides: []\n");
  });

  it("rejects a bad bundle name", async () => {
    const error = await copyBuiltin({ worktree: await worktree(), sourcesRoot: requireSources(), pluginIds: ["filesystem-read"], bundle: "My_Bundle", builtinManifests: BUILTIN_MANIFESTS }).catch((caught: unknown) => caught);
    expect(isCopyBuiltinError(error)).toBe(true);
  });
});
