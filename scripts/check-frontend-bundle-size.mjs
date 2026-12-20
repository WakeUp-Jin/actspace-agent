// 前端首屏 JS 体积检查。
// 读构建产物里的 index.html，把页面一打开就要加载的 JS 加起来：入口脚本（<script src>）和它静态引用的分块。
// 静态引用的分块从两处认：index.html 里的 <link rel="modulepreload">，和每个文件开头的 import 语句；
// 两处平时是同一批文件，关掉 Vite 的 build.modulePreload 后只剩后一处。动态 import() 的分块不算。
// 超过 scripts/frontend-bundle-budget.json 里登记的上限就失败。
//   desktop  apps/desktop/dist/index.html  桌面渲染端，首屏只有入口一个文件
//   web      apps/web/dist/index.html      Web / PWA，入口加预加载的 React、Markdown 和其余依赖
// 数字是未压缩的字节数，和 pnpm build 时 Vite 打印的 kB 同一个口径（1 kB = 1000 字节）。
// 上限比登记时的实际大小多 3%（向上取到 10 kB）：平常加功能不用每次改，一次多出一大块才会撞上，
// 比如某个库被打进了两份、只该懒加载的代码被首屏静态引用、生成的数据被根入口带进来。
// 撞上时先查是什么变大了，查法见 docs/learnings/2026-10/20261006-dev-only-code-out-of-bundle.md 第 4、5 节。
// 确实该变大：node scripts/check-frontend-bundle-size.mjs --update-budget，把改动后的上限一起提交，
// 并在 PR 里写明多出来的是什么。
// 要先有构建产物（pnpm build）；没有时失败，不跳过。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BUDGET_FILE = "scripts/frontend-bundle-budget.json";
export const TARGETS = [
  { id: "desktop", label: "桌面渲染端", html: "apps/desktop/dist/index.html" },
  { id: "web", label: "Web / PWA", html: "apps/web/dist/index.html" },
];
const HEADROOM_PERCENT = 3;
const ROUND_TO = 10_000;

const attribute = (attributes, name) => {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attributes);
  return match ? (match[1] ?? match[2]) : undefined;
};

/** index.html 的内容 → 首屏要加载的 JS 的地址：入口脚本和它预加载的分块，按出现顺序，不重复。 */
export function firstLoadScripts(html) {
  const urls = [];
  for (const [, tag, attributes] of html.matchAll(/<(script|link)\b([^>]*)>/gi)) {
    const url = tag.toLowerCase() === "script"
      ? attribute(attributes, "src")
      : attribute(attributes, "rel")?.toLowerCase() === "modulepreload" ? attribute(attributes, "href") : undefined;
    if (url && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

/**
 * 一个分块的内容 → 它开头的静态 import 引用的地址。
 * 只读开头：Rollup 把静态 import 排在分块最前面，Vite 至多在它们前面加一行 __vite__mapDeps；
 * 往后找会把代码里长得像 import 的字符串也算进来。
 */
export function staticImports(code) {
  const statement = /import\s*(?:[^"'();]*?\bfrom\s*)?["']([^"']+)["'];?\s*/y;
  statement.lastIndex = /^const __vite__mapDeps=[^\n]*\n/.exec(code)?.[0].length ?? 0;
  const urls = [];
  for (let match = statement.exec(code); match; match = statement.exec(code)) urls.push(match[1]);
  return urls;
}

/** 读一个文件的字节；文件不存在时返回 undefined，别的错误照常抛。直接读，不先查有没有：查完到读之间文件可能变。 */
function readIfExists(filePath) {
  try {
    return fs.readFileSync(filePath);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** 量一份构建产物 → { bytes, files: [{ file, bytes }] }，file 相对 index.html 所在目录。量不了就抛错。 */
export function measure(root, html) {
  const htmlPath = path.join(root, html);
  const page = readIfExists(htmlPath);
  if (!page) throw new Error(`找不到 ${html}，先运行 pnpm build`);
  const directory = path.dirname(htmlPath);
  const urls = firstLoadScripts(page.toString("utf8"));
  if (urls.length === 0) throw new Error(`${html} 里没有找到入口脚本`);
  const names = urls.map((url) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) throw new Error(`${html} 引用了不在构建产物里的脚本 ${url}`);
    // Vite 的地址有两种：桌面端相对 index.html（./assets/…），Web 从站点根算起（/assets/…），站点根就是 index.html 所在目录。
    return url.replace(/[?#].*$/, "").replace(/^\.?\//, "");
  });
  const files = [];
  // names 边走边长：每个文件静态引用的分块接在后面，直到没有新的。
  for (const file of names) {
    const content = readIfExists(path.join(directory, file));
    if (!content) throw new Error(`${html} 引用的 ${file} 不存在，重新运行 pnpm build`);
    files.push({ file, bytes: content.length });
    for (const url of staticImports(content.toString("utf8"))) {
      if (!url.startsWith(".")) continue;
      const imported = path.posix.join(path.posix.dirname(file), url);
      if (!names.includes(imported)) names.push(imported);
    }
  }
  return { bytes: files.reduce((sum, item) => sum + item.bytes, 0), files };
}

/** 按实际大小算上限：多留 3%，向上取到 10 kB。 */
export function budgetFor(bytes) {
  return Math.ceil((bytes * (100 + HEADROOM_PERCENT)) / (100 * ROUND_TO)) * ROUND_TO;
}

const kb = (bytes) => `${(bytes / 1000).toFixed(2)} kB`;

/**
 * 和登记的上限比较 → { problems: 超过上限或没有登记（失败）, notices: 离上限太远（可以收紧） }。
 * measured：{ [id]: { bytes } }；budget：{ [id]: { measuredBytes, maxBytes } }。
 */
export function compareWithBudget(measured, budget, targets = TARGETS) {
  const problems = [];
  const notices = [];
  for (const { id, label } of targets) {
    const bytes = measured[id]?.bytes;
    if (bytes === undefined) continue;
    const entry = budget[id];
    if (!entry || !Number.isFinite(entry.maxBytes)) {
      problems.push(`${label}：首屏 JS ${kb(bytes)}，${BUDGET_FILE} 里没有登记上限`);
      continue;
    }
    if (bytes > entry.maxBytes) {
      const since = Number.isFinite(entry.measuredBytes) ? `；登记上限时是 ${kb(entry.measuredBytes)}，多了 ${kb(bytes - entry.measuredBytes)}` : "";
      problems.push(`${label}：首屏 JS ${kb(bytes)}，上限 ${kb(entry.maxBytes)}，超出 ${kb(bytes - entry.maxBytes)}${since}`);
    } else if (bytes * (100 + 2 * HEADROOM_PERCENT) < entry.maxBytes * 100) {
      // 余量超过该留的两倍才提示，小幅变小不用每次都改上限。
      notices.push(`${label}：首屏 JS ${kb(bytes)}，比上限 ${kb(entry.maxBytes)} 小 ${kb(entry.maxBytes - bytes)}，可以运行 --update-budget 收紧`);
    }
  }
  return { problems, notices };
}

function describe(target, result, entry) {
  const width = Math.max(...result.files.map((item) => item.file.length));
  const limit = entry && Number.isFinite(entry.maxBytes) ? `（上限 ${kb(entry.maxBytes)}）` : "";
  return [
    `${target.label}：首屏 JS ${kb(result.bytes)}${limit}`,
    ...result.files.map((item) => `  ${item.file.padEnd(width)}  ${kb(item.bytes).padStart(10)}`),
  ];
}

/** 整个检查 → { ok, lines }。update 为真时改写上限文件，不比较。 */
export function run({ root = repoRoot, update = false, targets = TARGETS } = {}) {
  const budgetPath = path.join(root, BUDGET_FILE);
  const measured = {};
  const failures = [];
  for (const target of targets) {
    try { measured[target.id] = measure(root, target.html); } catch (error) { failures.push(error.message); }
  }
  if (failures.length) return { ok: false, lines: ["前端首屏 JS 体积检查没法进行：", ...failures.map((message) => `  ${message}`)] };

  if (update) {
    const next = Object.fromEntries(targets.map(({ id }) => [id, { measuredBytes: measured[id].bytes, maxBytes: budgetFor(measured[id].bytes) }]));
    fs.writeFileSync(budgetPath, `${JSON.stringify(next, null, 2)}\n`);
    return { ok: true, lines: [...targets.flatMap((target) => describe(target, measured[target.id], next[target.id])), `已写入上限 ${BUDGET_FILE}`] };
  }

  const budget = JSON.parse(readIfExists(budgetPath)?.toString("utf8") ?? "{}");
  const { problems, notices } = compareWithBudget(measured, budget, targets);
  const lines = [
    ...targets.flatMap((target) => describe(target, measured[target.id], budget[target.id])),
    ...notices.map((notice) => `提示：${notice}`),
  ];
  if (problems.length === 0) return { ok: true, lines: [...lines, "前端首屏 JS 体积检查通过"] };
  return {
    ok: false,
    lines: [
      ...lines,
      "前端首屏 JS 体积检查失败：",
      ...problems.map((problem) => `  ${problem}`),
      "先查是什么变大了：某个库被打进了两份、只该懒加载的代码被首屏静态引用、生成的数据被根入口带进来。",
      "查法见 docs/learnings/2026-10/20261006-dev-only-code-out-of-bundle.md 第 4、5 节。",
      "确实该变大：运行 node scripts/check-frontend-bundle-size.mjs --update-budget，把改动后的上限一起提交，并在 PR 里写明多出来的是什么。",
    ],
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { ok, lines } = run({ update: process.argv.includes("--update-budget") });
  for (const line of lines) (ok ? console.log : console.error)(line);
  if (!ok) process.exit(1);
}
