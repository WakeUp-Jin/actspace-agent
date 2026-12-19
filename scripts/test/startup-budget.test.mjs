// 启动预算：前三个用例测比较逻辑；后两个真的量一次，Host 要先 pnpm build:deps，渲染端现场构建到临时目录。
// 改到这些目录时 pnpm test:changed 会带上这个文件：apps/cli/、apps/desktop/、packages/host/agent-host/、packages/core/runtime/、
// packages/composition/cordis-adapter/、packages/im/im-feishu/、packages/im/im-email/。别的包的改动由全量测试和 CI 量。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { compareHost, compareRenderer, measureHost, measureRenderer, measureRendererBuild, moduleOwner, summarizeHost } from "../check-startup-budget.mjs";

const repoRoot = resolve(import.meta.dirname, "..", "..");
const budget = JSON.parse(readFileSync(join(repoRoot, "scripts", "startup-budget.json"), "utf8"));
// 预算只在 Linux 上比对：别的平台上换行符不同，字节数不一样。在那些平台上只确认能量出来。
const compared = process.platform === "linux";
const workspace = [{ name: "@x/runtime", dir: "packages/core/runtime" }, { name: "@x/cli", dir: "apps/cli" }];

test("模块按路径归到第三方包、工作区的包或数据目录", () => {
  const owner = (path) => moduleOwner(path, { root: "/repo", workspace });
  assert.deepEqual(owner("/repo/node_modules/.pnpm/zod@3.23.8/node_modules/zod/lib/index.js"), { external: true, name: "zod" });
  assert.deepEqual(owner("/repo/node_modules/.pnpm/@scope+pkg@1.0.0_peer@2/node_modules/@scope/pkg/dist/a.js"), { external: true, name: "@scope/pkg" });
  assert.deepEqual(owner("/repo/packages/core/runtime/dist/index.js"), { external: false, name: "@x/runtime" });
  assert.deepEqual(owner("/repo/apps/cli/dist/cli.js"), { external: false, name: "@x/cli" });
  assert.deepEqual(owner("/tmp/home/data/harness/artifacts/sha256-1/a.js"), { external: false, name: "数据目录里的 Harness 制品" });

  const summary = summarizeHost([
    { bytes: 100, owner: { external: true, name: "zod" } },
    { bytes: 50, owner: { external: true, name: "zod" } },
    { bytes: 30, owner: { external: true, name: "@scope/pkg" } },
    { bytes: 7, owner: { external: false, name: "@x/runtime" } },
  ]);
  assert.deepEqual({ modules: summary.modules, ownBytes: summary.ownBytes, externalBytes: summary.externalBytes, externalPackages: summary.externalPackages }, { modules: 4, ownBytes: 7, externalBytes: 180, externalPackages: ["@scope/pkg", "zod"] });
  assert.deepEqual(summary.packages[0], { name: "zod", external: true, modules: 2, bytes: 150 });
});

test("Host：多了第三方包、超过上限算失败；少了、明显变小只提示可以收紧", () => {
  const budget = { modules: 100, ownBytes: 1_000_000, externalBytes: 2_000_000, externalPackages: ["gone", "zod"] };
  const measured = (overrides) => ({ modules: 99, ownBytes: 990_000, externalBytes: 1_990_000, externalPackages: ["gone", "zod"], packages: [{ name: "zod", external: true, modules: 3, bytes: 4096 }, { name: "typescript", external: true, modules: 1, bytes: 9_000_000 }], ...overrides });

  assert.deepEqual(compareHost(measured({}), budget), { problems: [], notices: [] });

  const worse = compareHost(measured({ modules: 101, ownBytes: 1_000_001, externalBytes: 11_000_000, externalPackages: ["gone", "typescript", "zod"] }), budget);
  assert.equal(worse.problems.length, 4, worse.problems.join("\n"));
  assert.match(worse.problems[0], /^Host 启动时多加载了第三方包 typescript（1 个模块，8789 KB）/);
  assert.match(worse.problems[1], /^Host 启动时加载的模块数是 101，比预算 100 多了 1。/);
  assert.match(worse.problems[2], /^Host 启动时加载的自己的代码是 977 KB，比预算 977 KB 多了 1 字节。/);
  assert.match(worse.problems[3], /^Host 启动时加载的第三方代码是 10742 KB，比预算 1953 KB 多了 8789 KB。/);

  const better = compareHost(measured({ modules: 90, ownBytes: 500_000, externalPackages: ["zod"] }), budget);
  assert.deepEqual(better.problems, []);
  assert.deepEqual(better.notices, ["第三方包 gone 已经不在 Host 的启动路径上", "Host 启动时加载的模块数降到了 90（预算 100）", "Host 启动时加载的自己的代码降到了 488 KB（预算 977 KB）"]);
});

test("渲染端：首屏是入口脚本加 modulepreload 和样式表；懒加载的页面要留在首屏之外", () => {
  const html = [
    '<link rel="icon" href="./favicon.svg" />',
    '<script type="module" crossorigin src="./assets/index-AbCd1234.js"></script>',
    '<link rel="modulepreload" crossorigin href="./assets/vendor-Zz_9-xY0.js">',
    '<link rel="stylesheet" crossorigin href="./assets/index-Qq11Ww22.css">',
    '<link rel="stylesheet" href="https://example.com/font.css">',
  ].join("\n");
  const files = new Map([["index.html", 600], ["assets/index-AbCd1234.js", 1000], ["assets/vendor-Zz_9-xY0.js", 500], ["assets/index-Qq11Ww22.css", 200], ["assets/SettingsPage-Kk33Ll44.js", 300], ["assets/logo-Mm55Nn66.svg", 50]]);
  const measured = measureRenderer(html, files);
  assert.deepEqual(measured, { initialJs: ["assets/index-AbCd1234.js", "assets/vendor-Zz_9-xY0.js"], initialJsBytes: 1500, initialCssBytes: 200, chunks: ["assets/index-AbCd1234.js", "assets/vendor-Zz_9-xY0.js", "assets/SettingsPage-Kk33Ll44.js"] });
  // HTML 的标签名和属性名不分大小写，文件名分。
  const upperCase = '<SCRIPT TYPE="module" SRC="./assets/index-AbCd1234.js"></SCRIPT><LINK REL="modulepreload" HREF="./assets/vendor-Zz_9-xY0.js"><LINK REL="stylesheet" HREF="./assets/index-Qq11Ww22.css">';
  assert.deepEqual(measureRenderer(upperCase, files), measured);
  assert.throws(() => measureRenderer("<html></html>", files), /没有入口脚本/);
  assert.throws(() => measureRenderer(html, new Map()), /assets\/index-AbCd1234\.js 不在构建产物里/);

  const budget = { initialJsBytes: 1500, initialCssBytes: 200, lazyChunks: ["SettingsPage"] };
  assert.deepEqual(compareRenderer(measured, budget), { problems: [], notices: [] });
  assert.match(compareRenderer(measured, { ...budget, initialJsBytes: 1499 }).problems[0], /^渲染端首屏 JS 是 1500 字节，比预算 1499 字节 多了 1 字节。/);
  assert.match(compareRenderer(measured, { ...budget, initialCssBytes: 100 }).problems[0], /^渲染端首屏 CSS 是 200 字节，比预算 100 字节 多了 100 字节。/);
  assert.deepEqual(compareRenderer(measured, { ...budget, initialJsBytes: 3000 }).notices, ["渲染端首屏 JS 降到了 1500 字节（预算 3000 字节）"]);
  assert.match(compareRenderer({ ...measured, initialJs: [...measured.initialJs, "assets/SettingsPage-Kk33Ll44.js"] }, budget).problems[0], /^渲染端 SettingsPage 应该按需加载，现在进了首屏/);
  assert.match(compareRenderer(measured, { ...budget, lazyChunks: ["SettingsPage", "RosterPage"] }).problems[0], /^渲染端 RosterPage 不再是独立的 chunk/);
});

test("Host 启动加载的代码没有超过预算", { timeout: 180_000 }, async () => {
  const measured = await measureHost();
  assert.ok(measured.modules > 100 && measured.ownBytes > 0 && measured.externalBytes > 0, "没量到模块，追踪钩子没有生效");
  if (!compared) return;
  const { problems } = compareHost(measured, budget.host);
  assert.deepEqual(problems, [], `启动预算超了（修法见 scripts/check-startup-budget.mjs 开头）：\n${problems.join("\n")}`);
});

test("渲染端首屏没有超过预算，懒加载的页面还在首屏之外", { timeout: 600_000 }, async () => {
  const measured = await measureRendererBuild();
  assert.ok(measured.initialJsBytes > 0 && measured.initialCssBytes > 0, "没量到首屏的 JS 或 CSS");
  if (!compared) return;
  const { problems } = compareRenderer(measured, budget.renderer);
  assert.deepEqual(problems, [], `启动预算超了（修法见 scripts/check-startup-budget.mjs 开头）：\n${problems.join("\n")}`);
});
