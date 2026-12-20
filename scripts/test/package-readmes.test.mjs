import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPackageReadmes, parseTable } from "../check-package-readmes.mjs";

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

// 命令行入口。类别、默认这两列比的是构建出来的插件清单：没构建过就跳过，构建比源码旧时对不上。
// 脚本从自己的位置找仓库根，所以把它拷进临时仓库里跑；`build(rows)` 写一份构建出来的清单。
const scriptsDir = fileURLToPath(new URL("../", import.meta.url));

async function cli(overrides, fn) {
  const root = await realpath(await repo({ ...base, map: goodMap, readmes: { alpha: goodReadme }, ...overrides }));
  try {
    await mkdir(join(root, "scripts"));
    for (const name of ["check-package-readmes.mjs", "rebuild-hint.mjs"]) await copyFile(join(scriptsDir, name), join(root, "scripts", name));
    await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }));
    const dist = join(root, "packages", "core", "runtime", "dist");
    await mkdir(dist, { recursive: true });
    const build = rows => writeFile(join(dist, "plugin-catalog.js"), `export const PLUGIN_CATALOG = ${JSON.stringify(rows)};\nexport const PLUGIN_PACKAGES_OUTSIDE_DEFAULT = [];\n`);
    const check = () => spawnSync(process.execPath, [join(root, "scripts", "check-package-readmes.mjs")], { encoding: "utf8" });
    await fn({ build, check });
  } finally { await rm(root, { recursive: true, force: true }); }
}

test("without a build the category checks are skipped with a notice", async () => {
  await cli({ readmes: { alpha: readme(["| `tool-a` | 工具 | 全局 | 关 | 示例 |", "| `lib-b` | 库 | 库 | — | 示例 |"]) } }, async ({ check }) => {
    const result = check();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /category checks skipped: .*runtime not built/);
  });
});

// 必需的「仓库基础检查」不构建，走的就是这条路：不读构建的检查在这里也要生效。
test("without a build the frontmatter is still checked", async () => {
  await cli({ readmes: { alpha: pkgTable(goodRows) } }, async ({ check }) => {
    const result = check();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /category checks skipped: .*runtime not built/);
    assert.match(result.stderr, /packages\/alpha\/README\.md: no frontmatter/);
  });
});

test("with a build older than the source the category mismatches come with the rebuild hint, and a fresh build passes", async () => {
  await cli({}, async ({ build, check }) => {
    // 构建出来的清单还是登记 tool-a 之前的。
    await build([]);
    const stale = check();
    assert.equal(stale.status, 1, stale.stdout + stale.stderr);
    assert.match(stale.stderr, /"tool-a" 类别 is "会话" but the catalog implies "库"/);
    assert.match(stale.stderr, /pnpm build:deps/);

    await build(catalog);
    const fresh = check();
    assert.equal(fresh.status, 0, fresh.stdout + fresh.stderr);
    assert.match(fresh.stdout, /package README check passed/);
  });
});

test("a failure that does not read the build comes without the rebuild hint", async () => {
  await cli({ readmes: { alpha: readme(["| `tool-a` | 工具 | 会话 | 开 | 示例 |"]) } }, async ({ build, check }) => {
    await build(catalog);
    const structural = check();
    assert.equal(structural.status, 1, structural.stdout + structural.stderr);
    assert.match(structural.stderr, /package "lib-b" is not in the table/);
    assert.doesNotMatch(structural.stderr, /pnpm build:deps/);

    // 同一个检出配上旧的构建：两种失败一起报，提示说清它只针对类别、默认这两列。
    await build([]);
    const both = check();
    assert.match(both.stderr, /package "lib-b" is not in the table/);
    assert.match(both.stderr, /"tool-a" 类别 is "会话" but the catalog implies "库"/);
    const hint = both.stderr.split("\n").find(line => line.includes("pnpm build:deps")) ?? "";
    assert.match(hint, /类别.*默认/, both.stderr);
  });
});
