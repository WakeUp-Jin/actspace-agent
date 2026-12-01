import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CAPABILITIES, DOCS_ROOT, SDK_DIR, checkActspaceDocs, readSdkApi, renderActspaceDocs, writeActspaceDocs } from "../generate-actspace-docs.mjs";

// actspace-docs 的生成文档（references/api、references/plugins）和它们的来源对得上：
// 每个内置插件有一页、索引一行不多不少、SDK 的每个导出都出现在 api/ 里、清单一改 `--check` 就失败。
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const docsRoot = join(repoRoot, DOCS_ROOT);
const distCatalog = join(repoRoot, "packages/core/runtime/dist/plugin-catalog.js");

assert.ok(existsSync(distCatalog), "packages/core/runtime/dist 不完整：先运行 pnpm --filter \"@actspace/runtime...\" build。");
const { PLUGIN_CATALOG } = await import(pathToFileURL(distCatalog).href);
const read = (rel) => readFileSync(join(docsRoot, rel), "utf8");

test("every catalog plugin has a page, and the index has one row per plugin", () => {
  assert.ok(PLUGIN_CATALOG.length > 0);
  for (const entry of PLUGIN_CATALOG) {
    const file = join(docsRoot, "references/plugins", `${entry.id}.md`);
    assert.ok(existsSync(file), `缺少 references/plugins/${entry.id}.md`);
    const page = readFileSync(file, "utf8");
    assert.ok(page.startsWith(`# ${entry.manifest.display.title}（\`${entry.id}\`）`), `${entry.id} 的标题不对`);
    for (const service of entry.manifest.behaviors[0].provides ?? []) assert.ok(page.includes(`\`${service}\``), `${entry.id} 的页里没有提供的服务 ${service}`);
    for (const tool of entry.manifest.contributions.tools ?? []) assert.ok(page.includes(`\`${tool}\``), `${entry.id} 的页里没有工具 ${tool}`);
  }
  const pages = readdirSync(join(docsRoot, "references/plugins")).filter((name) => name.endsWith(".md") && name !== "index.md");
  assert.equal(pages.length, PLUGIN_CATALOG.length, "有页对不上目录里的条目");
  const rows = read("references/plugins/index.md").split("\n").filter((line) => /^\| \[`[^`]+`\]\([^)]+\.md\) \|/.test(line));
  assert.equal(rows.length, PLUGIN_CATALOG.length, "索引的行数应该等于目录里的条目数");
  for (const entry of PLUGIN_CATALOG) assert.ok(rows.some((row) => row.startsWith(`| [\`${entry.id}\`](${entry.id}.md) |`)), `索引里没有 ${entry.id}`);
});

test("every export of the plugin SDK appears in api/", async () => {
  const api = CAPABILITIES.map((capability) => read(`references/api/${capability.slug}.md`)).join("\n");
  const names = readSdkApi(repoRoot).flatMap((page) => page.items.map((item) => item.name));
  assert.ok(names.length > 20, "读到的导出太少，生成器可能没读对 SDK");
  for (const name of names) assert.ok(api.includes(`### \`${name}\``), `api/ 里没有 ${name}`);
  // 和运行时的导出对一遍：构建出来的 SDK 导出的每个值，都要在 api/ 里。
  const dist = join(repoRoot, SDK_DIR, "dist/index.js");
  if (existsSync(dist)) {
    for (const name of Object.keys(await import(pathToFileURL(dist).href))) assert.ok(api.includes(`### \`${name}\``), `构建出来的 SDK 导出了 ${name}，api/ 里没有`);
  }
  const index = read("references/api/index.md");
  for (const capability of CAPABILITIES) assert.ok(index.includes(`](${capability.slug}.md)`), `api/index.md 里没有 ${capability.slug}`);
});

test("changing a manifest makes --check fail, and regenerating makes it pass", async () => {
  const out = await mkdtemp(join(tmpdir(), "actspace-docs-"));
  try {
    const files = await renderActspaceDocs({ root: repoRoot });
    writeActspaceDocs(files, out);
    assert.deepEqual(checkActspaceDocs(files, out), []);

    // 改一个清单：标题和提供的服务都变。
    const changed = PLUGIN_CATALOG.map((entry, index) => index !== 0 ? entry : {
      ...entry,
      manifest: {
        ...entry.manifest,
        display: { ...entry.manifest.display, title: `${entry.manifest.display.title}（改过）` },
        behaviors: [{ ...entry.manifest.behaviors[0], provides: [...(entry.manifest.behaviors[0].provides ?? []), "test.extra"] }],
      },
    });
    const next = await renderActspaceDocs({ root: repoRoot, catalog: changed });
    const problems = checkActspaceDocs(next, out);
    assert.ok(problems.some((item) => item.startsWith(`references/plugins/${PLUGIN_CATALOG[0].id}.md`)), problems.join("\n"));
    assert.ok(problems.some((item) => item.startsWith("references/plugins/index.md")), problems.join("\n"));

    // 少一个条目：多出来的旧页也算过期。
    const fewer = await renderActspaceDocs({ root: repoRoot, catalog: PLUGIN_CATALOG.slice(1) });
    assert.ok(checkActspaceDocs(fewer, out).some((item) => item.includes(`${PLUGIN_CATALOG[0].id}.md`) && item.includes("不再生成")));

    writeActspaceDocs(next, out);
    assert.deepEqual(checkActspaceDocs(next, out), []);
  } finally { await rm(out, { recursive: true, force: true }); }
});

test("the checked-in pages are up to date", async () => {
  const files = await renderActspaceDocs({ root: repoRoot });
  assert.deepEqual(checkActspaceDocs(files, docsRoot), []);
});
