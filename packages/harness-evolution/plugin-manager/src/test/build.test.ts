import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { verifyPluginArtifact } from "@actspace/cordis-adapter";
import { afterEach, describe, expect, it } from "vitest";
import { buildBundle, checkImports, checkTypes, hostDigest, readBundleSources, rebuildFromSource, type SourceFile } from "../build.js";
import { cleanTempDirs, copiedReadFile, requireBuiltRuntime, sharedModules, sharedSpecifiers, tempDir, TYPES_ROOT } from "./fixtures.js";

afterEach(cleanTempDirs);

const file = (path: string, text: string): SourceFile => ({ path: `bundles/b/${path}`, text });

describe("checkImports", () => {
  const allowed = ["@actspace/tool-runtime"];
  const check = (text: string, path = "plugins/p/plugin.ts") => checkImports([file(path, text)], allowed, "bundles/b/");

  it("accepts relative, node: and listed imports", () => {
    expect(check('import { a } from "./a.js";\nimport { b } from "../../shared/b.js";\nimport fs from "node:fs";\nimport { t } from "@actspace/tool-runtime";\nexport { c } from "./c.js";\nconst d = await import("./d.js");\ntype T = import("@actspace/tool-runtime").X;\n')).toEqual([]);
  });

  it("leaves type-only package imports to the type check", () => {
    expect(check('import type { A } from "@actspace/approval";\nimport { type B, type C } from "@actspace/bundle";\nexport type { D } from "@actspace/agent";\nexport { type E } from "@actspace/agent";\ntype F = import("@actspace/context-disclosure").G;\n')).toEqual([]);
  });

  it.each([
    ['import x from "left-pad";\n', "共享模块名单"],
    ['import { type A, b } from "@actspace/approval";\n', "共享模块名单"],
    ['import "@actspace/approval";\n', "共享模块名单"],
    ['import type fs from "fs";\n', "node:fs"],
    ['import type { X } from "../../../other/x.js";\n', "插件包外面"],
    ['import fs from "fs";\n', "node:fs"],
    ['import x from "node:nope";\n', "内置模块"],
    ['import x from "../../../other/x.js";\n', "插件包外面"],
    ['const x = require("./x.js");\n', "require"],
    ['eval("1");\n', "eval"],
    ['const name = "./x.js";\nawait import(name);\n', "字符串字面量"],
    ['import x = require("./x.js");\n', "require"],
    ['export * from "@actspace/agent";\n', "共享模块名单"],
  ])("rejects %j", (text, words) => {
    const failures = check(text);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ stage: "check", file: "bundles/b/plugins/p/plugin.ts", line: expect.any(Number), column: expect.any(Number) });
    expect(`${failures[0]!.message}${failures[0]!.judgement}${failures[0]!.nextStep}`).toContain(words);
    expect(failures[0]!.judgement).toBeTruthy();
  });

  it("reports the line and column of the import", () => {
    expect(check('\n\n  import x from "left-pad";\n')[0]).toMatchObject({ line: 3, column: 17 });
  });
});

describe("checkTypes", () => {
  it("reports a type error with its file, line and column", async () => {
    requireBuiltRuntime();
    const bundleRoot = join(await tempDir(), "bad");
    await mkdir(join(bundleRoot, "plugins/p"), { recursive: true });
    await writeFile(join(bundleRoot, "package.json"), '{ "name": "bad", "version": "0.1.0", "description": "x", "type": "module" }\n');
    await writeFile(join(bundleRoot, "plugins/p/plugin.ts"), 'export function apply(): void {\n  const n: number = "text";\n  void n;\n}\n');
    const failures = await checkTypes(bundleRoot, TYPES_ROOT, "bundles/bad/");
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ stage: "check", file: "bundles/bad/plugins/p/plugin.ts", line: 2, column: 9 });
    expect(failures[0]!.message).toContain("TS2322");
  });
});

describe("read-file copy", () => {
  it("passes the import and type checks", async () => {
    const { bundleRoot } = await copiedReadFile();
    const sources = await readBundleSources(bundleRoot, "bundles/my-read/");
    expect(sources.length).toBeGreaterThan(0);
    expect(checkImports(sources, await sharedSpecifiers(), "bundles/my-read/")).toEqual([]);
    expect(await checkTypes(bundleRoot, TYPES_ROOT, "bundles/my-read/")).toEqual([]);
  });

  it("builds a verifiable artifact; same content gives the same id, one changed character a new one", async () => {
    const { bundleRoot } = await copiedReadFile();
    const artifactRoot = await tempDir();
    const shared = await sharedModules();
    const first = await buildBundle({ bundleRoot, sharedModules: shared, artifactRoot });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const verified = await verifyPluginArtifact(first.artifact);
    expect(verified.manifest.plugin).toMatchObject({ pluginId: "custom.my-read", behaviors: [{ entryId: "custom.my-read.filesystem-read", module: "./plugins/filesystem-read/src/plugin.js" }] });
    expect(verified.manifest.files.some((item) => item.path === "source/plugins/filesystem-read/src/plugin.ts")).toBe(true);
    expect(verified.manifest.sharedModules.map((item) => item.specifier)).toEqual(["@actspace/cordis-adapter", "@actspace/shared", "@actspace/tool-runtime"]);
    expect(JSON.parse(await readFile(join(first.artifact.root, "build.json"), "utf8"))).toMatchObject({ bundle: "my-read", hostDigest: hostDigest(shared) });

    const again = await buildBundle({ bundleRoot, sharedModules: shared, artifactRoot });
    expect(again.ok && again.artifact.artifactId).toBe(first.artifact.artifactId);

    const plugin = join(bundleRoot, "plugins/filesystem-read/src/line-range.ts");
    await writeFile(plugin, `${await readFile(plugin, "utf8")} `);
    const changed = await buildBundle({ bundleRoot, sharedModules: shared, artifactRoot });
    expect(changed.ok && changed.artifact.artifactId).not.toBe(first.artifact.artifactId);
  });

  it("rebuilds from the stored source and reports a broken source with file and line", async () => {
    const { bundleRoot } = await copiedReadFile();
    const artifactRoot = await tempDir();
    const shared = await sharedModules();
    const built = await buildBundle({ bundleRoot, sharedModules: shared, artifactRoot });
    if (!built.ok) throw new Error(JSON.stringify(built.failures));
    const rebuilt = await rebuildFromSource({ artifactRoot, artifactId: built.artifact.artifactId, sharedModules: shared, typesRoot: TYPES_ROOT });
    if (!rebuilt.ok) throw new Error(JSON.stringify(rebuilt.failures).slice(0, 2000));
    expect(rebuilt.artifact.artifactId).toBe(built.artifact.artifactId);

    // An app upgrade removed an export the stored source uses.
    const stored = join(built.artifact.root, "source/plugins/filesystem-read/src/line-range.ts");
    const broken = (await readFile(stored, "utf8")).replace(/^/, 'import { noSuchExport } from "@actspace/tool-runtime";\nvoid noSuchExport;\n');
    await writeFile(join(bundleRoot, "plugins/filesystem-read/src/line-range.ts"), broken);
    const brokenBuild = await buildBundle({ bundleRoot, sharedModules: shared, artifactRoot });
    if (!brokenBuild.ok) throw new Error(JSON.stringify(brokenBuild.failures));
    const result = await rebuildFromSource({ artifactRoot, artifactId: brokenBuild.artifact.artifactId, sharedModules: shared, typesRoot: TYPES_ROOT });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failures[0]).toMatchObject({ file: "bundles/my-read/plugins/filesystem-read/src/line-range.ts", line: 1 });
    // 两次构建加两次带类型检查的重建，CI 上会超过默认的 5 秒。
  }, 30_000);

  it("returns a build failure for a syntax error", async () => {
    const { bundleRoot } = await copiedReadFile();
    await writeFile(join(bundleRoot, "plugins/filesystem-read/src/line-range.ts"), "export const = ;\n");
    const result = await buildBundle({ bundleRoot, sharedModules: [], artifactRoot: await tempDir() });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failures[0]).toMatchObject({ stage: "build", file: "bundles/my-read/plugins/filesystem-read/src/line-range.ts", line: 1 });
  });
});
