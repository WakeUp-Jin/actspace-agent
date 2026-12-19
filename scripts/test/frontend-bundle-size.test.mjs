import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUDGET_FILE, TARGETS, budgetFor, compareWithBudget, firstLoadScripts, measure, run, staticImports } from "../check-frontend-bundle-size.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const DESKTOP_HTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <script type="module" crossorigin src="./assets/index-AAAA.js"></script>
    <link rel="stylesheet" crossorigin href="./assets/index-BBBB.css">
  </head>
  <body><div id="root"></div></body>
</html>`;

const WEB_HTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" href="/icons/icon.svg" type="image/svg+xml" />
    <script type="module" crossorigin src="/assets/main-AAAA.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/react-BBBB.js">
    <link href='/assets/vendor-CCCC.js' crossorigin rel='modulepreload'>
    <link rel="stylesheet" crossorigin href="/assets/main-DDDD.css">
  </head>
  <body><div id="root"></div></body>
</html>`;

/** 在临时目录里摆出构建产物：键是相对仓库根的路径，值是文件内容，只关心大小时给字节数。 */
function withBuild(files, body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bundle-size-"));
  try {
    for (const [relative, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
      fs.writeFileSync(path.join(root, relative), typeof content === "number" ? Buffer.alloc(content) : content);
    }
    return body(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const BUILD = {
  "apps/desktop/dist/index.html": DESKTOP_HTML,
  "apps/desktop/dist/assets/index-AAAA.js": 1_700_000,
  "apps/desktop/dist/assets/index-BBBB.css": 250_000,
  "apps/desktop/dist/assets/SettingsPage-EEEE.js": 300_000,
  "apps/web/dist/index.html": WEB_HTML,
  "apps/web/dist/assets/main-AAAA.js": 230_000,
  "apps/web/dist/assets/react-BBBB.js": 140_000,
  "apps/web/dist/assets/vendor-CCCC.js": 60_000,
  "apps/web/dist/assets/main-DDDD.css": 57_000,
};
const budgetJson = (budget) => `${JSON.stringify(budget, null, 2)}\n`;

test("finds the entry script and its preloaded chunks, not stylesheets or icons", () => {
  assert.deepEqual(firstLoadScripts(DESKTOP_HTML), ["./assets/index-AAAA.js"]);
  assert.deepEqual(firstLoadScripts(WEB_HTML), ["/assets/main-AAAA.js", "/assets/react-BBBB.js", "/assets/vendor-CCCC.js"]);
});

test("ignores inline scripts, other link types and a repeated address", () => {
  const html = `<script>window.x = 1;</script>
    <link rel="preload" as="font" href="/assets/font.woff2">
    <link rel="modulepreload" data-href="/assets/not-this.js" href="/assets/a.js">
    <script data-src="/assets/not-this-either.js" src="/assets/a.js"></script>`;
  assert.deepEqual(firstLoadScripts(html), ["/assets/a.js"]);
});

test("adds up the first-load scripts only, for both address styles", () => {
  withBuild(BUILD, (root) => {
    assert.deepEqual(measure(root, "apps/desktop/dist/index.html"), {
      bytes: 1_700_000,
      files: [{ file: "assets/index-AAAA.js", bytes: 1_700_000 }],
    });
    assert.deepEqual(measure(root, "apps/web/dist/index.html"), {
      bytes: 430_000,
      files: [
        { file: "assets/main-AAAA.js", bytes: 230_000 },
        { file: "assets/react-BBBB.js", bytes: 140_000 },
        { file: "assets/vendor-CCCC.js", bytes: 60_000 },
      ],
    });
  });
});

test("reads the static imports at the top of a chunk and nothing further down", () => {
  assert.deepEqual(
    staticImports('import{r as I,j as o}from"./react-BBBB.js";import"./polyfill-FFFF.js";import * as v from \'../shared/vendor-CCCC.js\';const a=1;'),
    ["./react-BBBB.js", "./polyfill-FFFF.js", "../shared/vendor-CCCC.js"],
  );
  assert.deepEqual(
    staticImports('const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./SettingsPage-EEEE.js"])))=>i.map(i=>d[i]);\nimport{a}from"./react-BBBB.js";const b=2;'),
    ["./react-BBBB.js"],
  );
  assert.deepEqual(staticImports('const a=()=>import("./SettingsPage-EEEE.js");const sample=\';import{x}from"./not-a-chunk.js";\';'), []);
});

test("counts a chunk the entry imports statically even when index.html does not preload it", () => {
  const sized = (head, bytes) => head.padEnd(bytes, " ");
  withBuild({
    "apps/web/dist/index.html": '<script type="module" crossorigin src="/assets/main-AAAA.js"></script>',
    "apps/web/dist/assets/main-AAAA.js": sized('import{r}from"./react-BBBB.js";import{v}from"./vendor-CCCC.js";const page=()=>import("./lazy-GGGG.js");', 230_000),
    "apps/web/dist/assets/react-BBBB.js": 140_000,
    "apps/web/dist/assets/vendor-CCCC.js": sized('import{r}from"./react-BBBB.js";import"./icons-HHHH.js";', 60_000),
    "apps/web/dist/assets/icons-HHHH.js": 20_000,
    "apps/web/dist/assets/lazy-GGGG.js": 500_000,
  }, (root) => {
    assert.deepEqual(measure(root, "apps/web/dist/index.html"), {
      bytes: 450_000,
      files: [
        { file: "assets/main-AAAA.js", bytes: 230_000 },
        { file: "assets/react-BBBB.js", bytes: 140_000 },
        { file: "assets/vendor-CCCC.js", bytes: 60_000 },
        { file: "assets/icons-HHHH.js", bytes: 20_000 },
      ],
    });
  });
});

test("refuses to measure a missing or incomplete build instead of passing", () => {
  withBuild({ "apps/web/dist/index.html": WEB_HTML, "apps/web/dist/assets/main-AAAA.js": 10 }, (root) => {
    assert.throws(() => measure(root, "apps/desktop/dist/index.html"), /找不到 apps\/desktop\/dist\/index\.html，先运行 pnpm build/);
    assert.throws(() => measure(root, "apps/web/dist/index.html"), /引用的 assets\/react-BBBB\.js 不存在/);
  });
  withBuild({ "apps/web/dist/index.html": "<html><body></body></html>" }, (root) => {
    assert.throws(() => measure(root, "apps/web/dist/index.html"), /没有找到入口脚本/);
  });
  withBuild({ "apps/web/dist/index.html": '<script src="https://cdn.example.com/a.js"></script>' }, (root) => {
    assert.throws(() => measure(root, "apps/web/dist/index.html"), /不在构建产物里的脚本 https:\/\/cdn\.example\.com\/a\.js/);
  });
});

test("leaves 3% of headroom, rounded up to 10 kB", () => {
  assert.equal(budgetFor(1_725_918), 1_780_000);
  assert.equal(budgetFor(591_538), 610_000);
  assert.equal(budgetFor(1_000_000), 1_030_000);
});

test("fails above the limit, says how much was added, and suggests tightening far below it", () => {
  const budget = { desktop: { measuredBytes: 1_700_000, maxBytes: 1_760_000 }, web: { measuredBytes: 430_000, maxBytes: 450_000 } };

  assert.deepEqual(compareWithBudget({ desktop: { bytes: 1_760_000 }, web: { bytes: 440_000 } }, budget), { problems: [], notices: [] });

  const over = compareWithBudget({ desktop: { bytes: 1_853_000 }, web: { bytes: 430_000 } }, budget);
  assert.deepEqual(over.problems, ["桌面渲染端：首屏 JS 1853.00 kB，上限 1760.00 kB，超出 93.00 kB；登记上限时是 1700.00 kB，多了 153.00 kB"]);
  assert.deepEqual(over.notices, []);

  const under = compareWithBudget({ desktop: { bytes: 1_700_000 }, web: { bytes: 300_000 } }, budget);
  assert.deepEqual(under.problems, []);
  assert.deepEqual(under.notices, ["Web / PWA：首屏 JS 300.00 kB，比上限 450.00 kB 小 150.00 kB，可以运行 --update-budget 收紧"]);
});

test("a target without a registered limit fails", () => {
  const { problems } = compareWithBudget({ desktop: { bytes: 1 }, web: { bytes: 2 } }, { desktop: { measuredBytes: 1, maxBytes: 10_000 } });
  assert.deepEqual(problems, [`Web / PWA：首屏 JS 0.00 kB，${BUDGET_FILE} 里没有登记上限`]);
});

test("the whole check passes within the limit and lists what was measured", () => {
  withBuild({ ...BUILD, [BUDGET_FILE]: budgetJson({ desktop: { measuredBytes: 1_700_000, maxBytes: 1_760_000 }, web: { measuredBytes: 430_000, maxBytes: 450_000 } }) }, (root) => {
    const { ok, lines } = run({ root });
    assert.equal(ok, true);
    assert.deepEqual(lines, [
      "桌面渲染端：首屏 JS 1700.00 kB（上限 1760.00 kB）",
      "  assets/index-AAAA.js  1700.00 kB",
      "Web / PWA：首屏 JS 430.00 kB（上限 450.00 kB）",
      "  assets/main-AAAA.js     230.00 kB",
      "  assets/react-BBBB.js    140.00 kB",
      "  assets/vendor-CCCC.js    60.00 kB",
      "前端首屏 JS 体积检查通过",
    ]);
  });
});

test("the whole check fails when a second copy of a library lands in the entry", () => {
  const build = { ...BUILD, "apps/desktop/dist/assets/index-AAAA.js": 1_853_000 };
  withBuild({ ...build, [BUDGET_FILE]: budgetJson({ desktop: { measuredBytes: 1_700_000, maxBytes: 1_760_000 }, web: { measuredBytes: 430_000, maxBytes: 450_000 } }) }, (root) => {
    const { ok, lines } = run({ root });
    assert.equal(ok, false);
    const text = lines.join("\n");
    assert.match(text, /前端首屏 JS 体积检查失败：\n {2}桌面渲染端：首屏 JS 1853\.00 kB，上限 1760\.00 kB，超出 93\.00 kB/);
    assert.match(text, /assets\/index-AAAA\.js {2}1853\.00 kB/);
    assert.match(text, /--update-budget/);
    assert.doesNotMatch(text, /检查通过/);
  });
});

test("the whole check fails without a build or without the limits file", () => {
  withBuild({ "apps/web/dist/index.html": WEB_HTML }, (root) => {
    const { ok, lines } = run({ root });
    assert.equal(ok, false);
    assert.match(lines.join("\n"), /找不到 apps\/desktop\/dist\/index\.html，先运行 pnpm build/);
  });
  withBuild(BUILD, (root) => {
    const { ok, lines } = run({ root });
    assert.equal(ok, false);
    assert.match(lines.join("\n"), /没有登记上限/);
  });
});

test("--update-budget writes the measured sizes and their limits", () => {
  withBuild({ ...BUILD, "scripts/.keep": "" }, (root) => {
    const { ok, lines } = run({ root, update: true });
    assert.equal(ok, true);
    assert.equal(lines.at(-1), `已写入上限 ${BUDGET_FILE}`);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, BUDGET_FILE), "utf8")), {
      desktop: { measuredBytes: 1_700_000, maxBytes: 1_760_000 },
      web: { measuredBytes: 430_000, maxBytes: 450_000 },
    });
    assert.equal(run({ root }).ok, true);
  });
});

test("the registered limits cover every target and follow the headroom rule", () => {
  const budget = JSON.parse(fs.readFileSync(path.join(repoRoot, BUDGET_FILE), "utf8"));
  assert.deepEqual(Object.keys(budget).sort(), TARGETS.map((target) => target.id).sort());
  for (const { id } of TARGETS) {
    assert.equal(budget[id].maxBytes, budgetFor(budget[id].measuredBytes), `${id}: 上限要用 --update-budget 生成，不手改`);
  }
});
