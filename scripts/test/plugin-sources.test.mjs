// 内置插件源码副本（T1.12）和类型声明目录（T1.13）。生成到临时目录，不碰运行时包的 dist。
// 前提和 check-plugin-catalog 一样：运行时包和各内部包已经构建（要读 dist/plugin-catalog.js 和各包的声明）。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generatePluginSources, hashFiles, PACKAGE_SOURCES_DIR, PLUGIN_SOURCES_DIR, RUNTIME_DIST } from "../generate-plugin-sources.mjs";
import { checkWithPluginTypes, formatDiagnostic, generatePluginTypes, PLUGIN_TYPES_DIR, typesTarget } from "../generate-plugin-types.mjs";
import { collectSharedModules } from "../generate-shared-modules.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
let outDir;
let catalog;
let result;

before(async () => {
  outDir = fs.mkdtempSync(path.join(tmpdir(), "actspace-plugin-sources-"));
  catalog = (await import(pathToFileURL(path.join(repoRoot, RUNTIME_DIST, "plugin-catalog.js")).href)).PLUGIN_CATALOG;
  result = await generatePluginSources({ root: repoRoot, outDir, catalog });
  generatePluginTypes({ root: repoRoot, outDir });
});
after(() => fs.rmSync(outDir, { recursive: true, force: true }));

function listFiles(dir, relative = "") {
  const out = [];
  for (const item of fs.readdirSync(path.join(dir, relative), { withFileTypes: true })) {
    const child = path.posix.join(relative, item.name);
    if (item.isDirectory()) out.push(...listFiles(dir, child));
    else out.push(child);
  }
  return out;
}

/** 把一份副本放到仓库外（像 worktree 那样），补上 `"type": "module"` 的 package.json。 */
async function placeOutsideRepo(t, id) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), `actspace-源码副本-${id}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Recursive cpSync can terminate Node 22.24 on Windows under a Chinese TEMP path.
  await fs.promises.cp(path.join(outDir, PLUGIN_SOURCES_DIR, id), dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), '{ "type": "module" }\n');
  return dir;
}

test("every catalog entry has a source copy whose source.json matches the manifest", () => {
  const ids = fs.readdirSync(path.join(outDir, PLUGIN_SOURCES_DIR)).sort();
  assert.deepEqual(ids, catalog.map((entry) => entry.id).sort());
  for (const entry of catalog) {
    const source = JSON.parse(fs.readFileSync(path.join(outDir, PLUGIN_SOURCES_DIR, entry.id, "source.json"), "utf8"));
    assert.equal(source.pluginId, entry.manifest.pluginId, entry.id);
    assert.equal(source.version, entry.manifest.version, entry.id);
    assert.ok(source.files.includes(source.entry), `${entry.id}: entry ${source.entry} is listed in files`);
    if (entry.codec) assert.ok(source.files.includes(source.codec), `${entry.id}: codec ${source.codec} is listed in files`);
  }
});

test("source.json files match the directory exactly, the hash matches, and no test files are copied", () => {
  for (const entry of catalog) {
    const dir = path.join(outDir, PLUGIN_SOURCES_DIR, entry.id);
    const source = JSON.parse(fs.readFileSync(path.join(dir, "source.json"), "utf8"));
    const onDisk = listFiles(dir).filter((file) => file !== "source.json").sort();
    assert.deepEqual(onDisk, [...source.files].sort(), entry.id);
    assert.equal(source.hash, hashFiles(dir, source.files), entry.id);
    for (const file of onDisk) assert.doesNotMatch(file, /\.(test|spec)\.tsx?$|(^|\/)(test|tests|__tests__)\//, `${entry.id}: ${file}`);
  }
});

test("copies are byte-identical to the repository files", () => {
  const read = JSON.parse(fs.readFileSync(path.join(outDir, PLUGIN_SOURCES_DIR, "filesystem-read", "source.json"), "utf8"));
  for (const file of read.files) {
    assert.deepEqual(fs.readFileSync(path.join(outDir, PLUGIN_SOURCES_DIR, "filesystem-read", file)), fs.readFileSync(path.join(repoRoot, "packages/fs/tool-fs-read", file)), file);
  }
});

test("non-code files read through import.meta.url and worker modules are part of the copy", () => {
  const files = (id) => JSON.parse(fs.readFileSync(path.join(outDir, PLUGIN_SOURCES_DIR, id, "source.json"), "utf8")).files;
  assert.ok(files("english-learning").includes("src/prompts/english-learning.md"));
  assert.ok(files("session-jsonl").includes("src/query-reader-worker.ts"));
});

test("package-sources holds package.json and non-test src of every shared internal package", () => {
  const expected = [...new Set(collectSharedModules(repoRoot).map((item) => item.specifier.split("/").slice(0, 2).join("/")).filter((name) => name.startsWith("@actspace/")))].sort();
  assert.deepEqual(result.packages.map((item) => item.packageName), expected);
  for (const { packageName, files } of result.packages) {
    const dir = path.join(outDir, PACKAGE_SOURCES_DIR, ...packageName.split("/"));
    assert.ok(files.includes("package.json"), packageName);
    assert.deepEqual(listFiles(dir).sort(), files, packageName);
    for (const file of files) assert.doesNotMatch(file, /\.(test|spec)\.tsx?$|(^|\/)(test|tests|__tests__|fixtures)\//, `${packageName}: ${file}`);
  }
});

test("the filesystem-read copy type-checks with plugin-types alone, from outside the repository", async (t) => {
  const dir = await placeOutsideRepo(t, "filesystem-read");
  const typesRoot = path.join(outDir, PLUGIN_TYPES_DIR);
  const source = JSON.parse(fs.readFileSync(path.join(dir, "source.json"), "utf8"));
  const { program, diagnostics } = checkWithPluginTypes(typesRoot, source.files.filter((file) => /\.tsx?$/.test(file)).map((file) => path.join(dir, file)));
  assert.deepEqual(diagnostics.map(formatDiagnostic), []);
  const real = (file) => fs.realpathSync(file);
  const outside = program.getSourceFiles().map((file) => real(file.fileName)).filter((file) => !file.startsWith(real(dir)) && !file.startsWith(real(typesRoot)));
  assert.deepEqual(outside, [], "every declaration comes from plugin-types");
});

test("every shared module resolves through plugin-types", (t) => {
  assert.ok(collectSharedModules(repoRoot).some(({ specifier }) => specifier === "@actspace/shared/composer-reference-validation"));
  const dir = fs.mkdtempSync(path.join(tmpdir(), "actspace-shared-imports-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "package.json"), '{ "type": "module" }\n');
  const lines = collectSharedModules(repoRoot).map((item, index) => `import type * as m${index} from ${JSON.stringify(item.specifier)};\nexport type T${index} = typeof m${index};`);
  fs.writeFileSync(path.join(dir, "imports.ts"), `${lines.join("\n")}\n`);
  const { diagnostics } = checkWithPluginTypes(path.join(outDir, PLUGIN_TYPES_DIR), [path.join(dir, "imports.ts")]);
  assert.deepEqual(diagnostics.map(formatDiagnostic), []);
});

test("typesTarget maps JS export targets to their declarations", () => {
  assert.equal(typesTarget("./dist/index.js"), "./dist/index.d.ts");
  assert.equal(typesTarget("./dist/index.mjs"), "./dist/index.d.mts");
  assert.equal(typesTarget({ types: "./a.d.ts", import: "./a.js" }), "./a.d.ts");
  assert.equal(typesTarget({ import: { types: "./b.d.ts" } }), "./b.d.ts");
  assert.equal(typesTarget({ types: { import: "./index.d.mts", default: "./index.d.ts" } }), "./index.d.mts");
  assert.equal(typesTarget("./style.css"), undefined);
});
