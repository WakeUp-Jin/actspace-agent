import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// FRONTEND_CHECK_REPO_ROOT 只给测试用，指向带 fixture 的临时仓库根。
const repoRoot = process.env.FRONTEND_CHECK_REPO_ROOT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// 扫描根列表；根目录不存在时静默跳过（web 在脚手架阶段可能还没有）。
// web 与 desktop 共用同一套颜色规则；差异：web 无强调色调色板（不检查 accents），暗色块可以是 data-theme="dark" 或 prefers-color-scheme 媒体查询，
// 且不要求 chart / scrollbar / annotation 这几类桌面专用 token。
const ran = [];
const TARGETS = [
  { name: "desktop", root: "apps/desktop/src/renderer", accents: true, optionalTokens: false },
  { name: "web", root: "apps/web/src", accents: false, optionalTokens: true },
];
const WEB_OPTIONAL_TOKEN = /^--act-(?:chart-series-|scrollbar-|color-annotation-highlight$)/;

const REQUIRED_THEME_TOKENS = [
  "--act-color-bg",
  "--act-color-surface",
  "--act-color-surface-subtle",
  "--act-color-surface-raised",
  "--act-color-sidebar",
  "--act-color-selected",
  "--act-color-sidebar-selected",
  "--act-color-hover-overlay",
  "--act-color-border",
  "--act-color-border-strong",
  "--act-color-meter-track",
  "--act-color-toggle-off",
  "--act-color-text",
  "--act-color-text-muted",
  "--act-color-text-faint",
  "--act-color-text-subtle",
  "--act-color-action",
  "--act-color-action-hover",
  "--act-color-on-action",
  "--act-color-operational",
  "--act-color-operational-hover",
  "--act-color-operational-soft",
  "--act-color-on-operational",
  "--act-color-info",
  "--act-color-info-hover",
  "--act-color-info-soft",
  "--act-color-on-info",
  "--act-color-warning",
  "--act-color-warning-soft",
  "--act-color-on-warning",
  "--act-color-danger",
  "--act-color-danger-hover",
  "--act-color-danger-soft",
  "--act-color-on-danger",
  "--act-color-on-danger-solid",
  "--act-color-success",
  "--act-color-success-soft",
  "--act-color-on-success",
  "--act-color-accent",
  "--act-color-accent-hover",
  "--act-color-on-accent",
  "--act-color-toggle-on",
  "--act-color-link",
  "--act-color-focus-ring",
  "--act-color-operational-focus-ring",
  "--act-color-selection",
  "--act-color-annotation-highlight",
  "--act-scrollbar-thumb-subtle",
  "--act-scrollbar-thumb-subtle-hover",
  "--act-chart-series-1",
  "--act-chart-series-2",
  "--act-chart-series-3",
  "--act-chart-series-4",
  "--act-chart-series-5",
  "--act-chart-series-6",
];

const LITERAL_ALLOWLIST = new Map([
  // 模型选项里 Thinking 开关的圆点（09 T12 从 Composer 搬来），与设置页开关一致。
  ["components/composer/ModelPicker.tsx", [/bg-white/]],
  // 开关的白色滑块：浅色、深色下都是白的。
  ["components/ui/Switch.tsx", [/bg-white/]],
]);

// HtmlRenderView 随功能减法 P3 删除后，不再有必须保留的字面量例外。
const REQUIRED_LITERAL_EXCEPTIONS = new Map([]);

// 文字层级在每种会垫在它下面的底色上的对比度门槛（front-视觉token规范.md §2）：
// text / muted / faint 是要读的字，按 WCAG 正文 4.5；subtle 只做装饰，按图形 3。
const TEXT_TIER_MIN_CONTRAST = [
  ["--act-color-text", 4.5],
  ["--act-color-text-muted", 4.5],
  ["--act-color-text-faint", 4.5],
  ["--act-color-text-subtle", 3],
];
const TEXT_BACKDROP_TOKENS = [
  "--act-color-bg",
  "--act-color-sidebar",
  "--act-color-surface",
  "--act-color-surface-subtle",
  "--act-color-surface-raised",
  "--act-color-hover-overlay",
  "--act-color-selected",
  "--act-color-sidebar-selected",
];
// 类别色（轨迹页用，front-视觉token规范.md §2）：--act-trajectory-on-<类别> 是类别标签上的字，垫在 --act-trajectory-<类别>-soft 上，
// 子工具的标签底介于 -soft 和 surface 之间，所以 surface 也查；按正文 4.5。
// --act-trajectory-<类别> 和 danger 画时间轴的色块，垫在每个 --act-trajectory-timeline* 上；按图形 3。
const CATEGORY_TOKEN_PREFIX = "--act-trajectory-";
const CATEGORY_TEXT_MIN_CONTRAST = 4.5;
const CATEGORY_FILL_MIN_CONTRAST = 3;
// 占位符是要读的字，归 faint（同上 §1 第 5 条）；subtle 过不了正文的门槛。
const SUBTLE_PLACEHOLDER_PATTERN = /placeholder:text-text-subtle(?![\w-])|::placeholder\s*\{[^}]*--act-color-text-subtle/;

let currentTarget = "desktop";
function fail(message) {
  console.error(`frontend theme check failed: [${currentTarget}] ${message}`);
  process.exitCode = 1;
}

function read(filePath) {
  return fs.readFileSync(filePath, "utf8");
}

function findBlock(source, marker, fromIndex = 0) {
  const start = source.indexOf(marker, fromIndex);
  if (start < 0) return null;
  const open = source.indexOf("{", start + marker.length);
  if (open < 0) return null;
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") depth -= 1;
    if (depth === 0) return source.slice(open + 1, index);
  }
  return null;
}

function allBlocks(source, marker) {
  const blocks = [];
  for (let start = source.indexOf(marker); start >= 0; start = source.indexOf(marker, start + marker.length)) {
    const block = findBlock(source, marker, start);
    if (block !== null) blocks.push(block);
  }
  return blocks;
}

function collectFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...collectFiles(absolute));
    else if (/\.(?:css|ts|tsx)$/.test(entry.name)) files.push(absolute);
  }
  return files;
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function contrast(a, b) {
  const luminance = (hex) =>
    [1, 3, 5]
      .map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255)
      .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
      .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/**
 * token 的六位 hex。按 blocks 的先后找它的声明：主题块在前，后面可以垫浅色块——主题块没重写的 token 沿用浅色块的写法，
 * 写法里引用的 token 仍然先按主题块取值（三个块在浏览器里都落在 :root 上，结果相同）。
 * 值可以是 hex、var(--另一个 token)、color-mix(in srgb, A p%, B)。
 */
function resolveHex(blocks, token, hops = 0) {
  if (hops > 6) return null;
  for (const block of blocks) {
    const value = block.match(new RegExp(`(?<![\\w-])${token}\\s*:\\s*([^;]+);`))?.[1].trim();
    if (value) return colorToHex(blocks, value, hops);
  }
  return null;
}

function colorToHex(blocks, value, hops) {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  const alias = value.match(/^var\((--[a-z0-9-]+)\)$/)?.[1];
  if (alias) return resolveHex(blocks, alias, hops + 1);
  const mix = value.match(/^color-mix\(\s*in srgb,\s*(\S+)\s+(\d+(?:\.\d+)?)%\s*,\s*(\S+)\s*\)$/);
  if (!mix) return null;
  const [first, second] = [mix[1], mix[3]].map((part) => colorToHex(blocks, part, hops + 1));
  if (!first || !second) return null;
  const share = Number(mix[2]) / 100;
  const channel = (offset) => Math.round(parseInt(first.slice(offset, offset + 2), 16) * share + parseInt(second.slice(offset, offset + 2), 16) * (1 - share));
  return `#${[1, 3, 5].map((offset) => channel(offset).toString(16).padStart(2, "0")).join("")}`;
}

/** 向下取两位，免得 4.499 印成 4.50。 */
const formatRatio = (ratio) => (Math.floor(ratio * 100) / 100).toFixed(2);

for (const target of TARGETS) {
  currentTarget = target.name;
  if (!fs.existsSync(path.join(repoRoot, target.root))) continue;
  const rendererRoot = path.join(repoRoot, target.root);
  if (!fs.existsSync(path.join(rendererRoot, "styles/tokens.css")) || !fs.existsSync(path.join(rendererRoot, "styles/tailwind.css"))) {
    fail(`${target.root}/styles/{tokens,tailwind}.css not found`);
    continue;
  }
  const tokensSource = read(path.join(rendererRoot, "styles/tokens.css"));
  const tailwindPath = path.join(rendererRoot, "styles/tailwind.css");
  const accentsPath = path.join(rendererRoot, "appearance/accents.ts");
  const lightBlock = findBlock(tokensSource, ":root");
  const darkBlock = findBlock(tokensSource, ':root[data-theme="dark"]');
  const mediaStart = tokensSource.indexOf("@media (prefers-color-scheme: dark)");
  const systemDarkBlock = findBlock(tokensSource, ':root[data-theme="system"]', mediaStart);
  const mediaDarkBlock = target.accents ? null : findBlock(tokensSource, "@media (prefers-color-scheme: dark)");
  const requiredTokens = target.optionalTokens ? REQUIRED_THEME_TOKENS.filter((token) => !WEB_OPTIONAL_TOKEN.test(token)) : REQUIRED_THEME_TOKENS;
  const blocksToCheck = target.accents
    ? [["light", lightBlock], ["dark", darkBlock], ["system-dark", systemDarkBlock]]
    : [["light", lightBlock], ["dark", darkBlock ?? mediaDarkBlock]];

  for (const [label, block] of blocksToCheck) {
    if (!block) {
      fail(`missing ${label} theme block`);
      continue;
    }
    for (const token of requiredTokens) {
      if (!new RegExp(`${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:`).test(block)) {
        fail(`${label} is missing ${token}`);
      }
    }
  }

  // 原生控件（复选框、数字框步进钮、滚动条拐角）按 color-scheme 绘制，不跟 --act-color-*（front-视觉token规范.md §3）：
  // base.css 要和 token 一样，每个主题分支各声明一次。分支的认定与上面的 blocksToCheck 相同。
  const basePath = path.join(rendererRoot, "styles/base.css");
  const baseSource = fs.existsSync(basePath) ? stripComments(read(basePath)) : "";
  const baseDarkBlocks = allBlocks(baseSource, ':root[data-theme="dark"]');
  const baseMediaBlocks = allBlocks(baseSource, "@media (prefers-color-scheme: dark)");
  const baseSystemBlocks = baseMediaBlocks.flatMap((media) => allBlocks(media, ':root[data-theme="system"]'));
  const schemesToCheck = target.accents
    ? [["light", "light", [baseSource]], ["dark", "dark", baseDarkBlocks], ["system-dark", "dark", baseSystemBlocks]]
    : [["light", "light", [baseSource]], ["dark", "dark", [...baseDarkBlocks, ...baseMediaBlocks]]];
  for (const [label, scheme, blocks] of schemesToCheck) {
    if (!blocks.some((block) => new RegExp(`color-scheme:\\s*${scheme}\\s*;`).test(block))) {
      fail(`styles/base.css does not declare color-scheme: ${scheme} for the ${label} theme`);
    }
  }

  // 文字层级 × 底色：每个主题分支各查一遍，web 与 desktop 一样。分支缺失已在上面报过，这里跳过。
  for (const [label, block] of [["light", lightBlock], ["dark", darkBlock], ["system-dark", systemDarkBlock ?? mediaDarkBlock]]) {
    if (!block) continue;
    const resolve = (token) => {
      const hex = resolveHex([block], token);
      if (!hex) fail(`text contrast check cannot resolve ${label} ${token} to a hex color`);
      return hex;
    };
    const backdrops = TEXT_BACKDROP_TOKENS.map((token) => [token, resolve(token)]).filter(([, hex]) => hex);
    for (const [tier, minimum] of TEXT_TIER_MIN_CONTRAST) {
      const text = resolve(tier);
      if (!text) continue;
      for (const [backdropToken, backdrop] of backdrops) {
        const ratio = contrast(text, backdrop);
        if (ratio < minimum) fail(`${label} ${tier} ${text} on ${backdropToken} ${backdrop} is ${formatRatio(ratio)}:1 (< ${minimum})`);
      }
    }

    // 类别色只在浅色块写一遍，这里按当前分支的取值重算。
    const themed = block === lightBlock || !lightBlock ? [block] : [block, lightBlock];
    const categoryTokens = [...(lightBlock ?? "").matchAll(new RegExp(`(?<![\\w-])${CATEGORY_TOKEN_PREFIX}([a-z-]+)\\s*:`, "g"))].map((match) => match[1]);
    const categories = categoryTokens.filter((name) => name.startsWith("on-")).map((name) => name.slice(3));
    const timelines = categoryTokens.filter((name) => name.startsWith("timeline")).map((name) => `${CATEGORY_TOKEN_PREFIX}${name}`);
    const fills = categories.length ? [...categories.map((name) => `${CATEGORY_TOKEN_PREFIX}${name}`), "--act-color-danger"] : [];
    const pairs = [
      ...categories.flatMap((name) => [`${CATEGORY_TOKEN_PREFIX}${name}-soft`, "--act-color-surface"].map((backdrop) => [`${CATEGORY_TOKEN_PREFIX}on-${name}`, backdrop, CATEGORY_TEXT_MIN_CONTRAST])),
      ...fills.flatMap((fill) => timelines.map((backdrop) => [fill, backdrop, CATEGORY_FILL_MIN_CONTRAST])),
    ];
    if (fills.length && !timelines.length) fail(`${CATEGORY_TOKEN_PREFIX}timeline is not defined; category fills have no backdrop to be checked against`);
    for (const [foregroundToken, backdropToken, minimum] of pairs) {
      const [foreground, backdrop] = [foregroundToken, backdropToken].map((token) => resolveHex(themed, token));
      if (!foreground || !backdrop) {
        fail(`category color check cannot resolve ${label} ${foreground ? backdropToken : foregroundToken} to a hex color`);
        continue;
      }
      const ratio = contrast(foreground, backdrop);
      if (ratio < minimum) fail(`${label} ${foregroundToken} ${foreground} on ${backdropToken} ${backdrop} is ${formatRatio(ratio)}:1 (< ${minimum})`);
    }
  }

  if (target.accents) {
    // 强调色调色板（front-视觉token规范.md §4）：accents.ts 每个 ID 都要有色样 token；
    // 非默认 ID 要有带浅深源值的 data-accent 块，且源值满足对比度门槛；默认 ID 不得定义源值。
    const DEFAULT_ACCENT_PALETTE = "default";
    const ACCENT_MIN_CONTRAST = 4.5;
    const accentRegistry = read(accentsPath).match(/ACCENT_PALETTES[^=]*=\s*\[([\s\S]*?)\];/)?.[1] ?? "";
    const accentIds = [...accentRegistry.matchAll(/\bid:\s*"([a-z0-9-]+)"/g)].map((match) => match[1]);

    function hexToken(block, token) {
      return block?.match(new RegExp(`${token}:\\s*(#[0-9a-f]{6})\\s*;`, "i"))?.[1] ?? null;
    }

    const sharedAccentBlock = findBlock(tokensSource, ':root[data-accent]:not([data-accent="default"])');
    const accentBackdrops = {
      light: {
        "on-accent": hexToken(sharedAccentBlock, "--act-palette-light-on-accent"),
        surface: hexToken(lightBlock, "--act-color-surface"),
        bg: hexToken(lightBlock, "--act-color-bg"),
        "surface-subtle": hexToken(lightBlock, "--act-color-surface-subtle"),
      },
      dark: {
        "on-accent": hexToken(sharedAccentBlock, "--act-palette-dark-on-accent"),
        surface: hexToken(darkBlock, "--act-color-surface"),
        bg: hexToken(darkBlock, "--act-color-bg"),
        "surface-raised": hexToken(darkBlock, "--act-color-surface-raised"),
      },
    };

    if (!accentIds.includes(DEFAULT_ACCENT_PALETTE)) fail(`appearance/accents.ts is missing default palette ${DEFAULT_ACCENT_PALETTE}`);
    if (lightBlock && /--act-palette-[a-z-]+\s*:/.test(lightBlock)) fail("light block must not define --act-palette-* source values (default palette falls back)");
    for (const id of accentIds) {
      const swatch = id === DEFAULT_ACCENT_PALETTE ? `--act-preview-accent-${id}-ink` : `--act-preview-accent-${id}`;
      if (lightBlock && !lightBlock.includes(`${swatch}:`)) fail(`light is missing accent swatch ${swatch}`);
      const block = findBlock(tokensSource, `:root[data-accent="${id}"]`);
      if (id === DEFAULT_ACCENT_PALETTE) {
        if (block) fail(`default accent palette must not have a :root[data-accent="${id}"] block`);
        continue;
      }
      if (!block) {
        fail(`tokens.css is missing :root[data-accent="${id}"] block`);
        continue;
      }
      for (const tone of ["light", "dark"]) {
        const accent = hexToken(block, `--act-palette-${tone}-accent`);
        if (!accent) {
          fail(`accent palette ${id} is missing a hex --act-palette-${tone}-accent`);
          continue;
        }
        for (const [label, backdrop] of Object.entries(accentBackdrops[tone])) {
          if (!backdrop) {
            fail(`accent contrast check cannot resolve ${tone} ${label}`);
            continue;
          }
          const ratio = contrast(accent, backdrop);
          if (ratio < ACCENT_MIN_CONTRAST) fail(`accent palette ${id} ${tone} ${accent} vs ${label} ${backdrop} is ${ratio.toFixed(2)}:1 (< ${ACCENT_MIN_CONTRAST})`);
        }
      }
    }
    for (const match of tokensSource.matchAll(/:root\[data-accent="([a-z0-9-]+)"\]/g)) {
      if (!accentIds.includes(match[1])) fail(`tokens.css defines unregistered accent palette ${match[1]}`);
    }
  }

  const definedRootTokens = new Set([...(lightBlock ?? "").matchAll(/(--[a-z0-9-]+)\s*:/g)].map((match) => match[1]));
  const tailwindSource = read(tailwindPath);
  for (const match of tailwindSource.matchAll(/var\((--act-[a-z0-9-]+)\)/g)) {
    if (!definedRootTokens.has(match[1])) fail(`tailwind.css references undefined ${match[1]}`);
  }

  // 其余文件：var(--act-x) 没给回退值时，--act-x 要有定义——样式表里的声明，或者组件按名字写进行内样式、setProperty 的。
  // 删掉或改名一个 token 后漏改的引用不会报错，那条声明只是悄悄失效。
  const sources = collectFiles(rendererRoot).map((filePath) => [path.relative(rendererRoot, filePath).split(path.sep).join("/"), stripComments(read(filePath))]);
  const definedTokens = new Set(
    sources.flatMap(([relative, source]) => [...source.matchAll(relative.endsWith(".css") ? /(--act-[a-z0-9-]+)\s*:/g : /["'`](--act-[a-z0-9-]+)["'`]/g)].map((match) => match[1])),
  );
  for (const [relative, source] of sources) {
    if (relative === "styles/tailwind.css") continue;
    const missing = new Set([...source.matchAll(/var\(\s*(--act-[a-z0-9-]+)\s*\)/g)].map((match) => match[1]).filter((token) => !definedTokens.has(token)));
    for (const token of missing) fail(`${relative} references undefined ${token}`);
  }

  const forbiddenLiteralPattern =
    /(?:text|bg|border|ring|outline|fill|stroke|from|via|to)-(?:black|white)(?:\/\d+)?|(?:text|bg|border|ring|outline|fill|stroke|from|via|to)-\[[^\]]*(?:#[0-9a-f]{3,8}|rgba?\(|hsla?\(|oklch\()[^\]]*\]|\[background:(?:linear|radial|conic)-gradient\([^\]]+\]/gi;

  for (const filePath of collectFiles(rendererRoot)) {
    const relative = path.relative(rendererRoot, filePath).split(path.sep).join("/");
    const source = read(filePath);

    if (/brand|--act-color-brand/i.test(source)) fail(`${relative} still contains legacy brand naming`);
    if (/\bwarm\b|--act-color-warm|on-warm/i.test(source)) fail(`${relative} still contains legacy warm naming`);

    if (relative === "styles/tokens.css" || relative === "styles/markdown.css") continue;

    const uncommented = stripComments(source);
    const allowed = target.accents ? (LITERAL_ALLOWLIST.get(relative) ?? []) : [];
    for (const match of uncommented.matchAll(forbiddenLiteralPattern)) {
      if (!allowed.some((pattern) => pattern.test(match[0]))) {
        fail(`${relative} contains non-theme-aware color utility ${match[0]}`);
      }
    }
    if (SUBTLE_PLACEHOLDER_PATTERN.test(uncommented)) fail(`${relative} colors a placeholder with text-subtle; placeholders use text-faint`);
  }

  for (const [relative, patterns] of target.accents ? REQUIRED_LITERAL_EXCEPTIONS : []) {
    const source = read(path.join(rendererRoot, relative));
    for (const pattern of patterns) {
      if (!pattern.test(source)) fail(`${relative} literal exception drifted; update its documented srcDoc palette intentionally`);
    }
  }
  ran.push(target.name);
}

if (!process.exitCode) console.log(`前端主题颜色契约检查通过（${ran.join("、")}）`);
