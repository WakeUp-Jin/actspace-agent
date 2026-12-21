// 启动预算：前面的用例测比较和认首屏文件的逻辑；最后三个真的量一次，都要先 pnpm build:deps，两个前端现场构建到临时目录。
// 改到这些目录时 pnpm test:changed 会带上这个文件：apps/cli/、apps/desktop/、apps/web/、packages/host/agent-host/、packages/core/runtime/、
// packages/composition/cordis-adapter/、packages/im/im-feishu/、packages/im/im-email/。别的包的改动由全量测试和 CI 量。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { FRONTENDS, PROCESSES, compareProcess, compareRenderer, measureHost, measureRenderer, measureRendererBuild, moduleOwner, staticImports, summarizeModules } from "../check-startup-budget.mjs";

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
  // 安装包里工作区的包装在 node_modules 下面，还是自己的代码。
  assert.deepEqual(owner("/opt/app/resources/app/node_modules/.pnpm/@x+runtime@file+packages+core+runtime/node_modules/@x/runtime/dist/index.js"), { external: false, name: "@x/runtime" });

  const summary = summarizeModules([
    { bytes: 100, owner: { external: true, name: "zod" } },
    { bytes: 50, owner: { external: true, name: "zod" } },
    { bytes: 30, owner: { external: true, name: "@scope/pkg" } },
    { bytes: 7, owner: { external: false, name: "@x/runtime" } },
  ]);
  assert.deepEqual({ modules: summary.modules, ownBytes: summary.ownBytes, externalBytes: summary.externalBytes, externalPackages: summary.externalPackages }, { modules: 4, ownBytes: 7, externalBytes: 180, externalPackages: ["@scope/pkg", "zod"] });
  assert.deepEqual(summary.packages[0], { name: "zod", external: true, modules: 2, bytes: 150 });
});

test("Host 和桌面主进程：多了第三方包、超过上限算失败；少了、明显变小只提示可以收紧", () => {
  const budget = { modules: 100, ownBytes: 1_000_000, externalBytes: 2_000_000, externalPackages: ["gone", "zod"] };
  const measured = (overrides) => ({ modules: 99, ownBytes: 990_000, externalBytes: 1_990_000, externalPackages: ["gone", "zod"], packages: [{ name: "zod", external: true, modules: 3, bytes: 4096 }, { name: "typescript", external: true, modules: 1, bytes: 9_000_000 }], ...overrides });

  assert.deepEqual(compareProcess(measured({}), budget, PROCESSES.host), { problems: [], notices: [] });

  const worse = compareProcess(measured({ modules: 101, ownBytes: 1_000_001, externalBytes: 11_000_000, externalPackages: ["gone", "typescript", "zod"] }), budget, PROCESSES.host);
  assert.equal(worse.problems.length, 4, worse.problems.join("\n"));
  assert.match(worse.problems[0], /^Host 启动时多加载了第三方包 typescript（1 个模块，8789 KB）/);
  assert.match(worse.problems[1], /^Host 启动时加载的模块数是 101，比预算 100 多了 1。/);
  assert.match(worse.problems[2], /^Host 启动时加载的自己的代码是 977 KB，比预算 977 KB 多了 1 字节。/);
  assert.match(worse.problems[3], /^Host 启动时加载的第三方代码是 10742 KB，比预算 1953 KB 多了 8789 KB。/);

  const better = compareProcess(measured({ modules: 90, ownBytes: 500_000, externalPackages: ["zod"] }), budget, PROCESSES.host);
  assert.deepEqual(better.problems, []);
  assert.deepEqual(better.notices, ["Host 的启动路径上已经没有第三方包 gone", "Host 启动时加载的模块数降到了 90（预算 100）", "Host 启动时加载的自己的代码降到了 488 KB（预算 977 KB）"]);

  // 桌面主进程用同一套比法，提示里换成它的名字和它在预算文件里的那一节。
  const desktop = compareProcess(measured({ externalPackages: ["gone", "typescript", "zod"] }), budget, PROCESSES.desktopMain);
  assert.deepEqual(desktop.problems, ["桌面主进程启动时多加载了第三方包 typescript（1 个模块，8789 KB）。启动时用不到就改成用到时再 import；确实要在启动时加载，把它加进预算的 desktopMain.externalPackages"]);
  assert.deepEqual(compareProcess(measured({}), undefined, PROCESSES.desktopMain), { problems: ["桌面主进程没有登记预算：在 scripts/startup-budget.json 里补上 desktopMain 一节"], notices: [] });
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

test("chunk 开头的静态 import 算进首屏；往后长得像 import 的字符串不算", () => {
  assert.deepEqual(
    staticImports('import{r as I,j as o}from"./react-BBBB2222.js";import"./polyfill-FFFF6666.js";import * as v from \'../shared/vendor-CCCC3333.js\';const a=1;'),
    ["./react-BBBB2222.js", "./polyfill-FFFF6666.js", "../shared/vendor-CCCC3333.js"],
  );
  assert.deepEqual(
    staticImports('const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./SettingsPage-EEEE5555.js"])))=>i.map(i=>d[i]);\nimport{a}from"./react-BBBB2222.js";const b=2;'),
    ["./react-BBBB2222.js"],
  );
  assert.deepEqual(staticImports('const a=()=>import("./SettingsPage-EEEE5555.js");const sample=\';import{x}from"./not-a-chunk.js";\';'), []);
});

test("前端首屏：入口静态 import 的 chunk 没写进 modulepreload 也算；从站点根算起的地址、单引号的属性都认", () => {
  // Web 的地址从站点根算起（/assets/…），桌面端相对 index.html（./assets/…）。
  const html = [
    '<link rel="manifest" href="/manifest.webmanifest" />',
    '<link rel="icon" href="/icons/icon.svg" type="image/svg+xml" />',
    '<script type="module" crossorigin src="/assets/main-AAAA1111.js"></script>',
    '<link rel="modulepreload" crossorigin href="/assets/react-BBBB2222.js">',
    "<link href='/assets/vendor-CCCC3333.js' crossorigin rel='modulepreload'>",
    '<link rel="stylesheet" crossorigin href="/assets/main-DDDD4444.css">',
  ].join("\n");
  const sources = {
    "assets/main-AAAA1111.js": 'import{r}from"./react-BBBB2222.js";import{v}from"./vendor-CCCC3333.js";const page=()=>import("./lazy-GGGG7777.js");',
    "assets/vendor-CCCC3333.js": 'import{r}from"./react-BBBB2222.js";import"./icons-HHHH8888.js";',
  };
  const files = new Map([["assets/main-AAAA1111.js", 230_000], ["assets/react-BBBB2222.js", 140_000], ["assets/vendor-CCCC3333.js", 60_000], ["assets/icons-HHHH8888.js", 20_000], ["assets/lazy-GGGG7777.js", 500_000], ["assets/main-DDDD4444.css", 57_000], ["sw.js", 9_000]]);
  const measured = measureRenderer(html, files, (name) => sources[name] ?? "");
  assert.deepEqual(measured.initialJs, ["assets/main-AAAA1111.js", "assets/react-BBBB2222.js", "assets/vendor-CCCC3333.js", "assets/icons-HHHH8888.js"]);
  assert.equal(measured.initialJsBytes, 450_000);
  assert.equal(measured.initialCssBytes, 57_000);
});

test("前端首屏：内联脚本、别的 link、带前缀的属性不算，同一个地址只算一次；量不全就报错", () => {
  const html = `<script>window.x = 1;</script>
    <link rel="preload" as="font" href="/assets/font.woff2">
    <link rel="modulepreload" data-href="/assets/not-this.js" href="/assets/a.js">
    <script data-src="/assets/not-this-either.js" src="/assets/a.js"></script>`;
  const files = new Map([["assets/a.js", 10], ["assets/not-this.js", 1000], ["assets/not-this-either.js", 1000], ["assets/font.woff2", 5000]]);
  const measured = measureRenderer(html, files);
  assert.deepEqual([measured.initialJs, measured.initialJsBytes, measured.initialCssBytes], [["assets/a.js"], 10, 0]);
  // 首屏的脚本不在构建产物里时量不全，不当成通过：引用了别的站点的脚本，或者入口静态 import 的文件没有构建出来。
  assert.throws(() => measureRenderer('<script src="https://cdn.example.com/a.js"></script>', files), /不在构建产物里的脚本 https:\/\/cdn\.example\.com\/a\.js/);
  assert.throws(() => measureRenderer('<script src="//cdn.example.com/a.js"></script>', files), /不在构建产物里的脚本 \/\/cdn\.example\.com\/a\.js/);
  assert.throws(() => measureRenderer('<script src="./assets/a.js"></script>', files, () => 'import"./gone-XXXX0000.js";'), /首屏要加载的 assets\/gone-XXXX0000\.js 不在构建产物里/);
});

test("只该有一份的库：打进两份算失败，一份都数不到也算失败", () => {
  const measured = { initialJs: ["assets/index-AbCd1234.js"], initialJsBytes: 1500, initialCssBytes: 200, chunks: ["assets/index-AbCd1234.js"], copies: { "highlight.js": 1 } };
  const budget = { initialJsBytes: 1500, initialCssBytes: 200, singleCopy: { "highlight.js": "Could not find the language" } };
  assert.deepEqual(compareRenderer(measured, budget), { problems: [], notices: [] });
  assert.match(compareRenderer({ ...measured, copies: { "highlight.js": 2 } }, budget).problems[0], /^渲染端的构建产物里 highlight\.js 有 2 份.*在 apps\/desktop\/vite\.config\.mts 的 resolve\.dedupe 里写上它$/);
  assert.match(compareRenderer({ ...measured, copies: { "highlight.js": 0 } }, budget).problems[0], /^渲染端的构建产物里找不到 highlight\.js 的文字「Could not find the language」，没法确认它只有一份/);
  // 量的时候没有数（没把 singleCopy 传给 measureRendererBuild）也按数不到算。
  assert.match(compareRenderer({ ...measured, copies: undefined }, budget).problems[0], /找不到 highlight\.js 的文字/);
});

test("前端没有登记预算、少登记一个上限都算失败；提示里写明是哪个前端", () => {
  const measured = { initialJs: ["assets/main-AAAA1111.js"], initialJsBytes: 1500, initialCssBytes: 200, chunks: ["assets/main-AAAA1111.js"] };
  assert.deepEqual(compareRenderer(measured, { initialJsBytes: 1500, initialCssBytes: 200 }, FRONTENDS.web), { problems: [], notices: [] });
  assert.deepEqual(compareRenderer(measured, undefined, FRONTENDS.web), { problems: ["Web 端没有登记预算：在 scripts/startup-budget.json 里补上它的一节"], notices: [] });
  assert.deepEqual(compareRenderer(measured, { initialJsBytes: 1500 }, FRONTENDS.web).problems, ["Web 端首屏 CSS 是 200 字节，预算里没有登记 initialCssBytes"]);
  assert.match(compareRenderer(measured, { initialJsBytes: 1499, initialCssBytes: 200 }, FRONTENDS.web).problems[0], /^Web 端首屏 JS 是 1500 字节，比预算 1499 字节 多了 1 字节。首屏用不到的页面和大依赖改成用到时再 import$/);
});

test("Host 启动加载的代码没有超过预算", { timeout: 180_000 }, async () => {
  const measured = await measureHost();
  assert.ok(measured.modules > 100 && measured.ownBytes > 0 && measured.externalBytes > 0, "没量到模块，追踪钩子没有生效");
  if (!compared) return;
  const { problems } = compareProcess(measured, budget.host, PROCESSES.host);
  assert.deepEqual(problems, [], `启动预算超了（修法见 scripts/check-startup-budget.mjs 开头）：\n${problems.join("\n")}`);
});

test("渲染端首屏没有超过预算，懒加载的页面还在首屏之外", { timeout: 600_000 }, async () => {
  const measured = await measureRendererBuild({ singleCopy: budget.renderer.singleCopy });
  assert.ok(measured.initialJsBytes > 0 && measured.initialCssBytes > 0, "没量到首屏的 JS 或 CSS");
  if (!compared) return;
  const { problems } = compareRenderer(measured, budget.renderer);
  assert.deepEqual(problems, [], `启动预算超了（修法见 scripts/check-startup-budget.mjs 开头）：\n${problems.join("\n")}`);
});

test("Web 端首屏没有超过预算", { timeout: 600_000 }, async () => {
  const measured = await measureRendererBuild({ app: FRONTENDS.web.app, singleCopy: budget.web?.singleCopy });
  assert.ok(measured.initialJsBytes > 0 && measured.initialCssBytes > 0, "没量到首屏的 JS 或 CSS");
  if (!compared) return;
  const { problems } = compareRenderer(measured, budget.web, FRONTENDS.web);
  assert.deepEqual(problems, [], `启动预算超了（修法见 scripts/check-startup-budget.mjs 开头）：\n${problems.join("\n")}`);
});
