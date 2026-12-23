import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkPackageReadmes, parseTable } from "../check-package-readmes.mjs";
import { loadPluginCatalogFromSource } from "../plugin-catalog-source.mjs";

const row = (id, loaders, defaultEnabled = true) => ({ id, manifest: { display: { defaultEnabled } }, module: `@actspace/${id}/plugin`, loaders });
const mapTable = rows => ["| 目录 | 职责 | 包数 | 类别 |", "| --- | --- | --- | --- |", ...rows].join("\n");
const pkgTable = rows => ["| 包 | 角色 | 类别 | 默认 | 职责 |", "| --- | --- | --- | --- | --- |", ...rows].join("\n");
// 能力目录的 README：开头的 frontmatter，后面是包表。
const readme = (rows, frontmatter = ['description: "示例能力。"', 'kind: "package-group"']) => ["---", ...frontmatter, "---", "", pkgTable(rows)].join("\n");

async function repo({ map, readmes, packages }) {
  const root = await mkdtemp(join(tmpdir(), "actspace-package-readmes-"));
  for (const [capability, names] of Object.entries(packages)) {
    for (const name of names) {
      await mkdir(join(root, "packages", capability, name), { recursive: true });
      await writeFile(join(root, "packages", capability, name, "package.json"), JSON.stringify({ name: `@actspace/${name}` }));
    }
  }
  await writeFile(join(root, "packages", "README.md"), map);
  for (const [capability, text] of Object.entries(readmes)) await writeFile(join(root, "packages", capability, "README.md"), text);
  return root;
}

const goodMap = mapTable(["| [`alpha/`](alpha/README.md) | 示例 | 2 | 会话、库 |"]);
const goodRows = ["| `tool-a` | 工具 | 会话 | 开 | 示例 |", "| `lib-b` | 库 | 库 | — | 示例 |"];
const goodReadme = readme(goodRows);
const catalog = [row("tool-a", ["harness"])];
const base = { packages: { alpha: ["tool-a", "lib-b"] } };

async function run(overrides) {
  const root = await repo({ ...base, map: goodMap, readmes: { alpha: goodReadme }, ...overrides });
  try { return await checkPackageReadmes({ repoRoot: root, catalog, outsideDefault: [] }); } finally { await rm(root, { recursive: true, force: true }); }
}

test("parseTable reads the table under a header", () => {
  assert.deepEqual(parseTable(goodReadme, "包").map(item => item["类别"]), ["会话", "库"]);
  assert.equal(parseTable("没有表格", "包"), undefined);
});

test("READMEs that match the repository pass", async () => {
  assert.deepEqual(await run({}), []);
});

test("a package missing from its capability table fails", async () => {
  const failures = await run({ readmes: { alpha: readme(["| `tool-a` | 工具 | 会话 | 开 | 示例 |"]) } });
  assert.deepEqual(failures, ['packages/alpha/README.md: package "lib-b" is not in the table']);
});

test("a table row for a package that does not exist fails", async () => {
  const failures = await run({ readmes: { alpha: `${goodReadme}\n| \`ghost\` | 库 | 库 | — | 示例 |` } });
  assert.deepEqual(failures, ['packages/alpha/README.md: table lists "ghost" but packages/alpha/ghost/ does not exist']);
});

test("a wrong category or default fails against the catalog", async () => {
  const failures = await run({ readmes: { alpha: readme(["| `tool-a` | 工具 | 全局 | 关 | 示例 |", "| `lib-b` | 库 | 库 | — | 示例 |"]) } });
  assert.equal(failures.length, 2);
  assert.match(failures[0], /"tool-a" 类别 is "全局" but the catalog implies "会话"/);
  assert.match(failures[1], /"tool-a" 默认 is "关" but the manifest implies "开"/);
});

test("a wrong category in the map fails", async () => {
  const failures = await run({ map: mapTable(["| [`alpha/`](alpha/README.md) | 示例 | 2 | 全局、库 |"]) });
  assert.deepEqual(failures, ['packages/README.md: "alpha/" 类别 is "全局、库" but its packages imply "会话、库"']);
});

test("a capability directory missing from the map, or a wrong package count, fails", async () => {
  assert.deepEqual(await run({ map: mapTable([]) }), ["packages/README.md: capability directory \"alpha/\" is not in the table"]);
  const failures = await run({ map: mapTable(["| [`alpha/`](alpha/README.md) | 示例 | 3 | 会话、库 |"]) });
  assert.deepEqual(failures, ['packages/README.md: "alpha/" says 3 packages but has 2']);
});

test("a missing capability README fails", async () => {
  const failures = await run({ readmes: {} });
  assert.deepEqual(failures, ["packages/alpha/README.md: missing"]);
});

test("a capability README without a leading frontmatter block fails", async () => {
  const expected = ["packages/alpha/README.md: no frontmatter (a leading --- block with description and kind)"];
  assert.deepEqual(await run({ readmes: { alpha: pkgTable(goodRows) } }), expected);
  // 不在文件开头的、没有收尾那一行 --- 的，都不算。
  assert.deepEqual(await run({ readmes: { alpha: `# alpha\n\n${goodReadme}` } }), expected);
  assert.deepEqual(await run({ readmes: { alpha: `---\ndescription: "示例能力。"\nkind: "package-group"\n\n${pkgTable(goodRows)}` } }), expected);
});

test("frontmatter without a description or a kind fails", async () => {
  assert.deepEqual(await run({ readmes: { alpha: readme(goodRows, ['kind: "package-group"']) } }), ["packages/alpha/README.md: frontmatter has no description"]);
  assert.deepEqual(await run({ readmes: { alpha: readme(goodRows, ['description: "示例能力。"']) } }), ["packages/alpha/README.md: frontmatter has no kind"]);
  // 写了键、没写值，等于没有。
  assert.deepEqual(await run({ readmes: { alpha: readme(goodRows, ['description: ""', "kind:"]) } }), [
    "packages/alpha/README.md: frontmatter has no description",
    "packages/alpha/README.md: frontmatter has no kind"
  ]);
});

test("without a catalog only the structure is checked", async () => {
  const root = await repo({ ...base, map: goodMap, readmes: { alpha: readme(["| `tool-a` | 工具 | 全局 | 关 | 示例 |", "| `lib-b` | 库 | 库 | — | 示例 |"]) } });
  try { assert.deepEqual(await checkPackageReadmes({ repoRoot: root }), []); } finally { await rm(root, { recursive: true, force: true }); }
});

// 类别、默认这两列比的是源码里的插件清单（packages/core/runtime/src/plugin-catalog.ts）。读它不装依赖、不构建：
// 必需的「仓库基础检查」就是这样跑的。下面的临时仓库只有源码，没有 node_modules，也没有 dist。
const scriptsDir = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

/** 包的 `package.json`：`exports` 和真实的包一样指向 dist。 */
const manifestJson = (name, subpaths) => JSON.stringify({
  name: `@actspace/${name}`,
  type: "module",
  exports: Object.fromEntries(subpaths.map(subpath => [subpath === "." ? "." : `./${subpath}`, { types: `./dist/${subpath === "." ? "index" : subpath}.d.ts`, import: `./dist/${subpath === "." ? "index" : subpath}.js`, default: `./dist/${subpath === "." ? "index" : subpath}.js` }])),
});

/**
 * 最小的一份源码，写法照着真实的清单：带类型标注，manifest 从各包的 `./manifest` 子路径导入，
 * manifest 自己从 `@actspace/cordis-adapter` 的包根拿 `defineBuiltinPluginManifest`。
 * `sources` 按相对仓库根的路径覆盖或追加文件。
 */
async function sourceRepo({ sources = {}, ...overrides } = {}) {
  const root = await realpath(await repo({
    packages: { alpha: ["tool-a", "lib-b", "cordis-adapter"] },
    map: mapTable(["| [`alpha/`](alpha/README.md) | 示例 | 3 | 会话、库 |"]),
    readmes: { alpha: readme([...goodRows, "| `cordis-adapter` | 库 | 库 | — | 示例 |"]) },
    ...overrides,
  }));
  const files = {
    "packages/alpha/tool-a/package.json": manifestJson("tool-a", ["manifest", "plugin"]),
    "packages/alpha/tool-a/src/manifest.ts": [
      'import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";',
      'import { TITLE, type Title } from "./title.js";',
      "const title: Title = TITLE;",
      'export const manifest = defineBuiltinPluginManifest({ id: "tool-a", display: { title, defaultEnabled: true } });',
    ].join("\n"),
    "packages/alpha/tool-a/src/title.ts": 'export type Title = string;\nexport const TITLE: Title = "工具 A";\n',
    "packages/alpha/cordis-adapter/package.json": manifestJson("cordis-adapter", [".", "manifest"]),
    // 包根还导出 Cordis 运行时，那是 npm 依赖，这里没有装。
    "packages/alpha/cordis-adapter/src/index.ts": 'import "cordis";\nexport * from "./manifest.js";\n',
    "packages/alpha/cordis-adapter/src/manifest.ts": [
      "export type PluginManifest = { readonly id: string; readonly display?: { readonly title: string; readonly defaultEnabled?: boolean } };",
      "export function defineBuiltinPluginManifest<const T extends PluginManifest>(manifest: T): T { return Object.freeze(manifest); }",
    ].join("\n"),
    "packages/core/runtime/src/plugin-catalog.ts": [
      'import type { PluginManifest } from "@actspace/cordis-adapter";',
      'import { manifest as toolAManifest } from "@actspace/tool-a/manifest";',
      'export type PluginLoader = "host" | "harness";',
      "export type PluginCatalogEntry = { readonly id: string; readonly manifest: PluginManifest; readonly module: string; readonly loaders: readonly PluginLoader[] };",
      "const harness = [\"harness\"] as const;",
      'export const PLUGIN_CATALOG: readonly PluginCatalogEntry[] = Object.freeze([{ id: "tool-a", manifest: toolAManifest, module: "@actspace/tool-a/plugin", loaders: harness }]);',
      "export const PLUGIN_PACKAGES_OUTSIDE_DEFAULT: readonly { readonly package: string; readonly reason: string }[] = Object.freeze([]);",
    ].join("\n"),
    ...sources,
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

async function withSourceRepo(options, fn) {
  const root = await sourceRepo(options);
  try { return await fn(root); } finally { await rm(root, { recursive: true, force: true }); }
}

const wrongCells = readme(["| `tool-a` | 工具 | 全局 | 关 | 示例 |", "| `lib-b` | 库 | 库 | — | 示例 |", "| `cordis-adapter` | 库 | 库 | — | 示例 |"]);

test("the catalog is read from TypeScript source: rows, loaders and the manifest's switch", async () => {
  await withSourceRepo({}, async (root) => {
    const { catalog, outsideDefault } = await loadPluginCatalogFromSource(root);
    assert.deepEqual(JSON.parse(JSON.stringify(catalog)), [
      { id: "tool-a", manifest: { id: "tool-a", display: { title: "工具 A", defaultEnabled: true } }, module: "@actspace/tool-a/plugin", loaders: ["harness"] },
    ]);
    assert.deepEqual(outsideDefault, []);
    assert.deepEqual(await checkPackageReadmes({ repoRoot: root, catalog, outsideDefault }), []);
  });
});

test("an import list of only types is dropped, not loaded", async () => {
  const manifest = [
    'import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";',
    'import { type Heavy } from "some-npm-package";',
    'export const manifest = defineBuiltinPluginManifest({ id: "tool-a", display: { title: "x" as Heavy, defaultEnabled: false } });',
  ].join("\n");
  await withSourceRepo({ sources: { "packages/alpha/tool-a/src/manifest.ts": manifest } }, async (root) => {
    const { catalog } = await loadPluginCatalogFromSource(root);
    assert.equal(catalog[0].manifest.display.defaultEnabled, false);
  });
});

// 编译成 CommonJS 的包（`@actspace/shared`）源码里的相对导入不带扩展名：`./x` 是 `x.ts`，没有这个文件时是 `x/index.ts`。
// manifest 从这种包的包根拿一个常量，读清单时就要照这个包自己的写法把它的源码读完。
test("a relative import without an extension is the .ts file, or else the index.ts of the directory", async () => {
  const sources = {
    "packages/alpha/lib-b/package.json": JSON.stringify({ name: "@actspace/lib-b", exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js", default: "./dist/index.js" } } }),
    "packages/alpha/lib-b/src/index.ts": 'export * from "./title";\nexport * from "./switches";\n',
    "packages/alpha/lib-b/src/title.ts": 'export const TITLE: string = "工具 A";\n',
    // 文件和目录同名时 tsc 取文件。
    "packages/alpha/lib-b/src/title/index.ts": 'export const TITLE: string = "目录里的";\n',
    // 名字里有点的也是没带扩展名：`@actspace/shared` 里有 `./generated/model-catalog.generated`。
    "packages/alpha/lib-b/src/switches/index.ts": 'export { ENABLED } from "./enabled.generated";\n',
    "packages/alpha/lib-b/src/switches/enabled.generated.ts": "export const ENABLED: boolean = false;\n",
    "packages/alpha/tool-a/src/manifest.ts": [
      'import { defineBuiltinPluginManifest } from "@actspace/cordis-adapter";',
      'import { ENABLED, TITLE } from "@actspace/lib-b";',
      'export const manifest = defineBuiltinPluginManifest({ id: "tool-a", display: { title: TITLE, defaultEnabled: ENABLED } });',
    ].join("\n"),
  };
  await withSourceRepo({ sources }, async (root) => {
    const { catalog } = await loadPluginCatalogFromSource(root);
    assert.deepEqual(catalog[0].manifest.display, { title: "工具 A", defaultEnabled: false });
  });
});

test("what a manifest imports has to be readable without node_modules or a build; the failure names the import", async () => {
  const importing = specifier => `import "${specifier}";\nexport const manifest = { id: "tool-a" };\n`;
  for (const [specifier, reason] of [
    ["left-pad", /packages\/alpha\/tool-a\/src\/manifest\.ts imports "left-pad", which is not a workspace package/],
    ["@actspace/ghost/manifest", /packages\/alpha\/tool-a\/src\/manifest\.ts imports "@actspace\/ghost\/manifest", which is not a workspace package/],
    ["@actspace/cordis-adapter/codec", /packages\/alpha\/tool-a\/src\/manifest\.ts imports "@actspace\/cordis-adapter\/codec", which @actspace\/cordis-adapter does not export/],
    ["./missing.js", /packages\/alpha\/tool-a\/src\/manifest\.ts imports "\.\/missing\.js", but packages\/alpha\/tool-a\/src\/missing\.ts does not exist/],
    ["./missing", /packages\/alpha\/tool-a\/src\/manifest\.ts imports "\.\/missing", but neither packages\/alpha\/tool-a\/src\/missing\.ts nor packages\/alpha\/tool-a\/src\/missing\/index\.ts exists/],
  ]) {
    await withSourceRepo({ sources: { "packages/alpha/tool-a/src/manifest.ts": importing(specifier) } }, async (root) => {
      await assert.rejects(loadPluginCatalogFromSource(root), reason);
    });
  }
  // 装了依赖也一样：不看 node_modules 里有没有，本机和「仓库基础检查」的结果才一样。
  await withSourceRepo({ sources: { "packages/alpha/tool-a/src/manifest.ts": importing("left-pad") } }, async (root) => {
    await mkdir(join(root, "node_modules", "left-pad"), { recursive: true });
    await writeFile(join(root, "node_modules", "left-pad", "package.json"), JSON.stringify({ name: "left-pad", main: "index.js" }));
    await writeFile(join(root, "node_modules", "left-pad", "index.js"), "");
    await assert.rejects(loadPluginCatalogFromSource(root), /imports "left-pad", which is not a workspace package/);
  });
});

test("a manifest can take from the root of cordis-adapter only what its manifest source exports", async () => {
  const manifest = 'import { defineBuiltinPluginManifest, createCordisRoot } from "@actspace/cordis-adapter";\nexport const manifest = defineBuiltinPluginManifest({ id: String(createCordisRoot) });\n';
  await withSourceRepo({ sources: { "packages/alpha/tool-a/src/manifest.ts": manifest } }, async (root) => {
    await assert.rejects(loadPluginCatalogFromSource(root), (error) => {
      assert.match(error.message, /does not provide an export named 'createCordisRoot'/);
      assert.match(error.message, /the root of @actspace\/cordis-adapter is read from its src\/manifest\.ts/);
      return true;
    });
  });
});

test("a catalog source without the two exports is refused", async () => {
  await withSourceRepo({ sources: { "packages/core/runtime/src/plugin-catalog.ts": "export const PLUGIN_CATALOG = [];\n" } }, async (root) => {
    await assert.rejects(loadPluginCatalogFromSource(root), /does not export PLUGIN_PACKAGES_OUTSIDE_DEFAULT as an array/);
  });
});

// 这个仓库自己：不读 dist 也不读 node_modules。有构建产物时（CI 的脚本测试在构建之后跑）顺带核对两边读到的一样。
test("this repository's catalog reads from source and its READMEs match it", async () => {
  const fromSource = await loadPluginCatalogFromSource(repoRoot);
  assert.ok(fromSource.catalog.length > 50, `${fromSource.catalog.length} rows`);
  assert.deepEqual(await checkPackageReadmes({ repoRoot, ...fromSource }), []);
  const built = join(repoRoot, "packages/core/runtime/dist/plugin-catalog.js");
  if (!existsSync(built)) return;
  const fromBuild = await import(pathToFileURL(built).href);
  const cells = rows => rows.map(entry => [entry.id, entry.module, entry.loaders, entry.manifest.display?.defaultEnabled]);
  // 构建比源码旧时这一条会失败：先 pnpm build:deps。它不影响 check:docs，那边只读源码。
  assert.deepEqual(cells(fromSource.catalog), cells(fromBuild.PLUGIN_CATALOG));
  assert.deepEqual(fromSource.outsideDefault, fromBuild.PLUGIN_PACKAGES_OUTSIDE_DEFAULT);
});

// 命令行入口。脚本从自己的位置找仓库根，所以把它拷进临时仓库里跑。
async function cli(options, fn) {
  await withSourceRepo(options, async (root) => {
    await mkdir(join(root, "scripts"));
    for (const name of ["check-package-readmes.mjs", "plugin-catalog-source.mjs"]) await copyFile(join(scriptsDir, name), join(root, "scripts", name));
    await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }));
    const build = async rows => {
      const dist = join(root, "packages", "core", "runtime", "dist");
      await mkdir(dist, { recursive: true });
      await writeFile(join(dist, "plugin-catalog.js"), `export const PLUGIN_CATALOG = ${JSON.stringify(rows)};\nexport const PLUGIN_PACKAGES_OUTSIDE_DEFAULT = [];\n`);
    };
    const check = () => spawnSync(process.execPath, [join(root, "scripts", "check-package-readmes.mjs")], { encoding: "utf8" });
    await fn({ build, check, root });
  });
}

test("without a build or installed dependencies the category and default columns are checked", async () => {
  await cli({ readmes: { alpha: wrongCells } }, async ({ check }) => {
    const result = check();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /package README check failed \(2\):/);
    assert.match(result.stderr, /"tool-a" 类别 is "全局" but the catalog implies "会话"/);
    assert.match(result.stderr, /"tool-a" 默认 is "关" but the manifest implies "开"/);
    assert.doesNotMatch(result.stdout + result.stderr, /skipped/);
  });
  // 通过时只有一行：Node 对内置 TypeScript 转换的「实验性」提示不出现在每次运行的输出里。
  await cli({}, async ({ check }) => {
    const result = check();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stdout, "package README check passed\n");
    assert.equal(result.stderr, "");
  });
});

test("a build older than the source is not read", async () => {
  // 构建出来的清单还是登记 tool-a 之前的：写对了的 README 照样通过，不提示重新构建。
  await cli({}, async ({ build, check }) => {
    await build([]);
    const result = check();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /package README check passed/);
  });
  // 反过来：README 和旧的构建对得上、和源码对不上，要报。
  const matchesStaleBuild = readme(["| `tool-a` | 库 | 库 | — | 示例 |", "| `lib-b` | 库 | 库 | — | 示例 |", "| `cordis-adapter` | 库 | 库 | — | 示例 |"]);
  await cli({ readmes: { alpha: matchesStaleBuild }, map: mapTable(["| [`alpha/`](alpha/README.md) | 示例 | 3 | 库 |"]) }, async ({ build, check }) => {
    await build([]);
    const result = check();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /"tool-a" 类别 is "库" but the catalog implies "会话"/);
    assert.doesNotMatch(result.stderr, /pnpm build:deps/);
  });
});

test("the frontmatter is checked in the same run", async () => {
  await cli({ readmes: { alpha: pkgTable([...goodRows, "| `cordis-adapter` | 库 | 库 | — | 示例 |"]) } }, async ({ check }) => {
    const result = check();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /package README check failed \(1\):\npackages\/alpha\/README\.md: no frontmatter/);
  });
});

test("a catalog that cannot be read from source fails the check instead of skipping the two columns", async () => {
  const broken = 'import "left-pad";\nexport const manifest = { id: "tool-a" };\n';
  await cli({ sources: { "packages/alpha/tool-a/src/manifest.ts": broken }, readmes: { alpha: readme(goodRows) } }, async ({ check }) => {
    const result = check();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /package README check failed \(2\):/);
    assert.match(result.stderr, /plugin catalog: could not be read from packages\/core\/runtime\/src\/plugin-catalog\.ts, so the 类别 and 默认 columns were not checked/);
    assert.match(result.stderr, /packages\/alpha\/tool-a\/src\/manifest\.ts imports "left-pad"/);
    // 不读清单的检查照常报。
    assert.match(result.stderr, /package "cordis-adapter" is not in the table/);
  });
});
