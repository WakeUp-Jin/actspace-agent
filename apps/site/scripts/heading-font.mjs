#!/usr/bin/env node
// 生成标题衬线体（Noto Serif SC SemiBold）的子集，说明见 apps/site/DESIGN.md「标题字体」。
//
//   pnpm build && pnpm fonts          重新生成两个子集和 src/styles/fonts.css
//   pnpm build && pnpm fonts:check    只看现在的子集缺哪些字，不联网、不写文件
//
// 从构建好的 dist/ 里找出用衬线体的文字，分两组：
//   core      每页都预加载：所有页面的 h1、首页的 h2 / h3、带 data-serif 的元素，加上 ASCII 和常用标点
//   sections  文档和博客正文里的 h2，只在用到的页面下载（靠 unicode-range）
// 子集向 Google Fonts 的 text= 接口要，所以生成时要能访问 fonts.googleapis.com，机器上要有 curl。
// 不重新生成也不会出错：子集里没有的字，浏览器会去 public/fonts/heading/slices/ 里按分片取，只是多下载一些。
import { execFileSync } from 'node:child_process';
import { mkdtemp, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const fontsDir = path.join(root, 'src/assets/fonts');
const manifestPath = path.join(fontsDir, 'heading-chars.json');
const cssPath = path.join(root, 'src/styles/fonts.css');
const FAMILY = 'Noto Serif SC';
const WEIGHT = 600;
// Google Fonts 按 UA 决定给什么格式，要一个支持 woff2 的浏览器 UA。
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const ALWAYS = [
  ...Array.from({ length: 0x7e - 0x20 + 1 }, (_, index) => String.fromCodePoint(0x20 + index)),
  ...'，。、：；？！「」『』（）《》—…·',
];

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (text) => text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name) => {
  if (name[0] !== '#') return ENTITIES[name] ?? whole;
  return String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
});

/** 去掉一段 HTML 里的标签，只留文字。逐字扫，不用正则替换。 */
function stripTags(fragment) {
  let text = '';
  let inTag = false;
  for (const char of fragment) {
    if (char === '<') inTag = true;
    else if (char === '>') inTag = false;
    else if (!inTag) text += char;
  }
  return text;
}

/** 取出某种标签（或带 data-serif 的元素）里的文字。同名标签不嵌套，用正则找范围就够。 */
function textOf(html, tag) {
  const pattern = tag === 'data-serif'
    ? /<([a-z][\w-]*)\b[^>]*\sdata-serif\b[^>]*>([\s\S]*?)<\/\1>/gi
    : new RegExp(`<(${tag})\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'gi');
  return [...html.matchAll(pattern)].map((match) => decode(stripTags(match[2]))).join('');
}

async function htmlFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile() && entry.name.endsWith('.html')).map((entry) => path.join(entry.parentPath, entry.name));
}

async function collect() {
  let files;
  try {
    files = await htmlFiles(dist);
  } catch {
    throw new Error('没有找到 dist/，先运行 pnpm build。');
  }
  const core = new Set(ALWAYS);
  const sections = new Set();
  for (const file of files) {
    const page = path.relative(dist, file).split(path.sep).join('/');
    if (page.startsWith('preview/')) continue;
    const html = await readFile(file, 'utf8');
    const add = (set, tags) => { for (const tag of tags) for (const char of textOf(html, tag)) if (char.trim()) set.add(char); };
    add(core, ['h1', 'data-serif']);
    if (page === 'index.html') add(core, ['h2', 'h3']);
    // 博客列表的 h2 是文章标题，和文章页的 h1 是同一批字
    if (page === 'blog/index.html') add(core, ['h2']);
    else if (page.startsWith('docs/') || page.startsWith('blog/')) add(sections, ['h2']);
  }
  for (const char of core) sections.delete(char);
  const sort = (set) => [...set].sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
  return { core: sort(core), sections: sort(sections) };
}

/** 把字符压成 unicode-range 的写法：连续的码位合成一段。 */
function unicodeRange(chars) {
  const points = chars.map((char) => char.codePointAt(0)).sort((a, b) => a - b);
  const ranges = [];
  for (const point of points) {
    const last = ranges.at(-1);
    if (last && point === last[1] + 1) last[1] = point;
    else ranges.push([point, point]);
  }
  const hex = (value) => value.toString(16).toUpperCase();
  return ranges.map(([from, to]) => (from === to ? `U+${hex(from)}` : `U+${hex(from)}-${hex(to)}`)).join(', ');
}

/** 和仓库里其他下载脚本一样用 curl：它认 https_proxy，Node 的 fetch 不认。只允许 https。 */
function curl(url, file, extra = []) {
  execFileSync('curl', ['-fsSL', '--retry', '3', '--proto', '=https', ...extra, '-o', file, url], { stdio: ['ignore', 'inherit', 'inherit'] });
}

const MAX_SUBSET_BYTES = 1024 * 1024;

/** 向 Google Fonts 要只含这些字的 woff2，核对过再放到 target。返回字节数。 */
async function downloadSubset(chars, target, workDir) {
  const name = path.basename(target, '.woff2');
  const cssFile = path.join(workDir, `${name}.css`);
  const partial = path.join(workDir, `${name}.woff2`);
  curl(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(FAMILY)}:wght@${WEIGHT}&text=${encodeURIComponent(chars.join(''))}`, cssFile, ['-A', USER_AGENT]);
  const source = /src:\s*url\(([^)]+)\)\s*format\(['"]woff2['"]\)/.exec(await readFile(cssFile, 'utf8'))?.[1];
  if (!source) throw new Error('Google Fonts 的返回里没有 woff2 地址');
  if (!source.startsWith('https://fonts.gstatic.com/')) throw new Error(`字体地址不在 fonts.gstatic.com 上：${source}`);
  curl(source, partial);
  const { size } = await stat(partial);
  const handle = await open(partial);
  const magic = Buffer.alloc(4);
  await handle.read(magic, 0, 4, 0);
  await handle.close();
  if (magic.toString('latin1') !== 'wOF2') throw new Error(`${name} 下载到的不是 woff2 文件`);
  if (size > MAX_SUBSET_BYTES) throw new Error(`${name} 有 ${size} 字节，子集不该这么大`);
  await rename(partial, target);
  return size;
}

const fontsCss = (sectionsRange) => `/* 这个文件由 scripts/heading-font.mjs 生成，不要手改。说明见 apps/site/DESIGN.md「标题字体」。
   标题衬线体是 Noto Serif SC SemiBold（600），分两层：
   第一层是这里的两个子集，只收现在标题里用到的字。core 每页预加载；sections 是文档和博客正文里的 h2，用到才下载。
   第二层是完整字体的 101 个分片（public/fonts/heading/slices.css，页面底部加载，字体名 "ActSpace Serif Rest"），
   子集里没有的字从那里取，所以新写的标题不用先重新生成子集。 */
@font-face {
  font-family: "ActSpace Serif";
  src: url("../assets/fonts/noto-serif-sc-600-core.woff2") format("woff2");
  font-weight: 600;
  font-display: swap;
}
@font-face {
  font-family: "ActSpace Serif";
  src: url("../assets/fonts/noto-serif-sc-600-sections.woff2") format("woff2");
  font-weight: 600;
  font-display: swap;
  unicode-range: ${sectionsRange};
}
`;

async function readManifest() {
  try {
    return JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch {
    return { core: '', sections: '' };
  }
}

const wanted = await collect();
console.log(`core ${wanted.core.length} 个字，sections ${wanted.sections.length} 个字`);

if (process.argv.includes('--check')) {
  const manifest = await readManifest();
  const have = new Set([...manifest.core, ...manifest.sections]);
  const missing = [...wanted.core, ...wanted.sections].filter((char) => !have.has(char));
  if (missing.length) {
    console.log(`现在的子集缺 ${missing.length} 个字：${missing.join('')}`);
    console.log('页面照常显示（缺的字走分片），运行 pnpm fonts 可以把它们收进子集。');
  } else {
    console.log('现在的子集够用。');
  }
} else {
  // 先下到临时目录，两个都核对过再换掉仓库里的文件。临时目录建在字体目录旁边，rename 不跨盘。
  const workDir = await mkdtemp(path.join(fontsDir, '.download-'));
  try {
    const core = await downloadSubset(wanted.core, path.join(workDir, 'core.ok.woff2'), workDir);
    const sections = await downloadSubset(wanted.sections, path.join(workDir, 'sections.ok.woff2'), workDir);
    await rename(path.join(workDir, 'core.ok.woff2'), path.join(fontsDir, 'noto-serif-sc-600-core.woff2'));
    await rename(path.join(workDir, 'sections.ok.woff2'), path.join(fontsDir, 'noto-serif-sc-600-sections.woff2'));
    await writeFile(cssPath, fontsCss(unicodeRange(wanted.sections)));
    await writeFile(manifestPath, `${JSON.stringify({ core: wanted.core.join(''), sections: wanted.sections.join('') }, null, 2)}\n`);
    console.log(`已写入：core ${core} 字节，sections ${sections} 字节`);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
