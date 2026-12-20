import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITIES, SDK_DIR } from "../generate-actspace-docs.mjs";

// check:packages 里读构建产物的三步：check-plugin-catalog、generate-plugin-loader --check、generate-actspace-docs --check。
// 构建产物缺了或比源码旧时，它们失败的输出要说先跑 pnpm build:deps。
// 每例把脚本拷进一个临时的「仓库」，在里面摆出没构建过、或构建产物比源码旧的样子，再跑脚本看输出。
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
// generate-actspace-docs 一加载就要 typescript：拷出去的脚本靠 NODE_PATH 找到仓库里装的那份。
const typescriptModules = dirname(dirname(createRequire(join(repoRoot, "packages/util/shared/package.json")).resolve("typescript/package.json")));

async function inRepo(scripts, files, fn) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "actspace-rebuild-hint-")));
  const write = async (file, content) => {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), content);
  };
  const run = (script, ...args) => spawnSync(process.execPath, [join(root, "scripts", script), ...args], {
    encoding: "utf8", env: { ...process.env, NODE_PATH: typescriptModules },
  });
  try {
    await mkdir(join(root, "scripts"));
    for (const name of [...scripts, "rebuild-hint.mjs"]) await copyFile(join(repoRoot, "scripts", name), join(root, "scripts", name));
    for (const [file, content] of Object.entries(files)) await write(file, content);
    await fn({ run, write });
  } finally { await rm(root, { recursive: true, force: true }); }
}

const catalogModule = (outsideDefault) => [
  "export const PLUGIN_CATALOG = [];",
  `export const PLUGIN_PACKAGES_OUTSIDE_DEFAULT = ${JSON.stringify(outsideDefault)};`,
  "export const SEED_DISABLED_HOST_ENTRIES = [];",
  "export const seedDisabledPlugins = () => [];",
  "",
].join("\n");

// 源码里有一个插件包 @actspace/newcomer，构建出来的插件目录还是加它之前的。
const STALE_BUILD = {
  "packages/core/runtime/package.json": JSON.stringify({ name: "@actspace/runtime", type: "module" }),
  "packages/core/runtime/dist/plugin-catalog.js": catalogModule([]),
  "packages/example/newcomer/package.json": JSON.stringify({ name: "@actspace/newcomer" }),
  "packages/example/newcomer/src/plugin.ts": "export {};\n",
  "apps/cli/cordis.yml": "",
};

// 文档生成脚本要读的源码和构建产物，各取最小的一份：SDK 的能力文件是空模块，插件目录是空的。
const SDK_SOURCE = Object.fromEntries(["index.ts", ...CAPABILITIES.map((capability) => capability.file)].map((file) => [`${SDK_DIR}/src/${file}`, "export {};\n"]));
const DOCS_BUILD = {
  "packages/core/runtime/package.json": JSON.stringify({ name: "@actspace/runtime", type: "module" }),
  "packages/core/runtime/dist/plugin-catalog.js": catalogModule([]),
  "packages/core/runtime/dist/harness/plugin-edits-host.js": "export const effectiveTimingOf = () => ({});\n",
  "packages/harness-evolution/harness-repo/package.json": JSON.stringify({ name: "@actspace/harness-repo", type: "module" }),
  "packages/harness-evolution/harness-repo/dist/index.js": "export const classifyEffective = () => ({});\n",
};

function assertOnlyTheMissingBuild(result) {
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /找不到构建产物 packages\/core\/runtime\/dist\/plugin-catalog\.js/);
  assert.match(result.stderr, /pnpm build:deps/);
  assert.doesNotMatch(result.stderr, /\n\s+at |ERR_MODULE_NOT_FOUND/, "没构建过只该说先构建，不带调用栈");
}

function assertRebuildBeforeRegenerate(result, command) {
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const rebuild = result.stderr.indexOf("pnpm build:deps");
  const regenerate = result.stderr.indexOf(command);
  assert.ok(rebuild !== -1 && regenerate !== -1 && rebuild < regenerate, `要先说重新构建，再说 ${command}：\n${result.stderr}`);
}

test("the plugin catalog check asks for a build when nothing was built", async () => {
  await inRepo(["check-plugin-catalog.mjs"], {}, ({ run }) => {
    assertOnlyTheMissingBuild(run("check-plugin-catalog.mjs"));
  });
});

test("the plugin catalog check fails on a stale build with the rebuild hint, and passes once the build is fresh", async () => {
  await inRepo(["check-plugin-catalog.mjs"], STALE_BUILD, async ({ run, write }) => {
    const stale = run("check-plugin-catalog.mjs");
    assert.equal(stale.status, 1, stale.stdout + stale.stderr);
    assert.match(stale.stderr, /@actspace\/newcomer: has src\/plugin\.ts but is neither in PLUGIN_CATALOG/);
    assert.match(stale.stderr, /pnpm build:deps/);

    await write("packages/core/runtime/dist/plugin-catalog.js", catalogModule([{ package: "@actspace/newcomer" }]));
    const fresh = run("check-plugin-catalog.mjs");
    assert.equal(fresh.status, 0, fresh.stdout + fresh.stderr);
    assert.match(fresh.stdout, /plugin catalog check passed/);
  });
});

test("the plugin loader check asks for a build when nothing was built", async () => {
  await inRepo(["generate-plugin-loader.mjs"], {}, ({ run }) => {
    assertOnlyTheMissingBuild(run("generate-plugin-loader.mjs", "--check"));
  });
});

test("the plugin loader check says to rebuild before regenerating", async () => {
  // 检出里的 cordis.yml 已经有 newcomer 这一行，旧的构建产物生成不出它。
  const checkedIn = "# 由 scripts/generate-plugin-loader.mjs 生成，勿手改\n- id: newcomer\n  name: \"@actspace/newcomer/plugin\"\n";
  await inRepo(["generate-plugin-loader.mjs"], { ...STALE_BUILD, "packages/core/runtime/cordis.yml": checkedIn }, ({ run }) => {
    const stale = run("generate-plugin-loader.mjs", "--check");
    assert.match(stale.stderr, /packages\/core\/runtime\/cordis\.yml .*out of date/);
    assertRebuildBeforeRegenerate(stale, "pnpm generate:plugin-loader");
  });
});

const DOCS_SCRIPTS = ["generate-actspace-docs.mjs", "check-plugin-identity.mjs"];

test("the actspace-docs check asks for a build when nothing was built", async () => {
  await inRepo(DOCS_SCRIPTS, SDK_SOURCE, ({ run }) => {
    const result = run("generate-actspace-docs.mjs", "--check");
    assertOnlyTheMissingBuild(result);
    assert.match(result.stderr, /packages\/harness-evolution\/harness-repo\/dist\/index\.js/);
  });
});

test("the actspace-docs check says to rebuild before regenerating", async () => {
  // 这个「仓库」里没有生成过文档，每一页都算过期。
  await inRepo(DOCS_SCRIPTS, { ...SDK_SOURCE, ...DOCS_BUILD }, ({ run }) => {
    const stale = run("generate-actspace-docs.mjs", "--check");
    assert.match(stale.stderr, /生成文档不是最新/);
    assertRebuildBeforeRegenerate(stale, "pnpm generate:actspace-docs");
  });
});
