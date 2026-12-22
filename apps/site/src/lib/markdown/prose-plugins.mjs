// 文档与博客正文的构建期结构变换（Sätteri hast 插件，运行在 Shiki 高亮之后、标题 id 之前）。
// 只改结构、不改原文；样式由 docs.css（文档）与 blog-article.css（博客 M2）分别决定。
import { fileURLToPath } from "node:url";
import { HEADING_TAGS, SKIP_TAGS, spacedTextValue } from "./cjk-spacing.mjs";

/** @typedef {NonNullable<import('@astrojs/markdown-satteri').SatteriProcessorOptions['hastPlugins']>[number]} HastPlugin */

const LANGUAGE_LABELS = {
  bash: "Bash", sh: "Shell", shell: "Shell", zsh: "Shell", console: "Shell",
  js: "JavaScript", javascript: "JavaScript", jsx: "JSX",
  ts: "TypeScript", typescript: "TypeScript", tsx: "TSX",
  json: "JSON", jsonc: "JSON", yaml: "YAML", yml: "YAML", toml: "TOML",
  md: "Markdown", markdown: "Markdown", html: "HTML", xml: "XML", css: "CSS",
  go: "Go", python: "Python", py: "Python", rust: "Rust", diff: "Diff", sql: "SQL",
  plaintext: "Text", text: "Text", txt: "Text", plain: "Text",
};
const EMOJI_START = /^\s*(\p{Extended_Pictographic}️?)\s*/u;
const HEADING_NUMBER = /^(\s*)(\d+(?:\.\d+)*|[一二三四五六七八九十]+)([、.．]\s*)/;
// CommonMark 不把紧贴中文标点的 ** 当成强调定界符（「将**元信息（名称）**加载」），原文会漏出星号。
const STRANDED_STRONG = /\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*/g;

/** @param {string} tagName @param {Record<string, unknown>} properties @param {any[]} children */
const h = (tagName, properties, children) => ({ type: "element", tagName, properties, children });
/** @param {string} value */
const text = (value) => ({ type: "text", value });
/** @param {any} node */
const isBlankText = (node) => node.type === "text" && !node.value.trim();

/** @param {any} node */
function plainText(node) {
  if (node.type === "text") return node.value ?? "";
  return Array.isArray(node.children) ? node.children.map(plainText).join("") : "";
}

/** @param {any} node 只有一张图的段落里的那个 img。 */
function soleImage(node) {
  if (node?.type !== "element" || node.tagName !== "p") return undefined;
  const content = node.children.filter((child) => !isBlankText(child));
  return content.length === 1 && content[0].type === "element" && content[0].tagName === "img" ? content[0] : undefined;
}

/** @param {any} node 整段只有一对 *斜体* 的段落：紧跟在图后面时，它是手写的图注。 */
function captionContent(node) {
  if (node?.type !== "element" || node.tagName !== "p") return undefined;
  const content = node.children.filter((child) => !isBlankText(child));
  return content.length === 1 && content[0].type === "element" && content[0].tagName === "em" ? content[0].children : undefined;
}

/** @param {any[]} siblings @param {number} from @param {1 | -1} step 跳过空白文本，取相邻的兄弟节点。 */
function neighbour(siblings, from, step) {
  for (let i = from + step; i >= 0 && i < siblings.length; i += step) if (!isBlankText(siblings[i])) return siblings[i];
  return undefined;
}

/** 单图段落 → figure；图注优先用紧跟其后的手写图注，没有再用 alt。复用原 img 节点，保留 Astro 的图片优化。 */
function toFigure(node, next) {
  const img = soleImage(node);
  if (!img) return undefined;
  const alt = typeof img.properties?.alt === "string" ? img.properties.alt.trim() : "";
  const caption = captionContent(next) ?? (alt ? [text(alt)] : undefined);
  return h("figure", {}, caption ? [img, h("figcaption", {}, caption)] : [img]);
}

/** emoji 开头的顶层段落 → 提示块，emoji 进左侧槽位。 */
function toCallout(node) {
  const [first, ...rest] = node.children;
  if (first?.type !== "text") return undefined;
  const match = EMOJI_START.exec(first.value);
  if (!match) return undefined;
  const remainder = first.value.slice(match[0].length);
  return h("div", { className: ["callout"] }, [
    h("span", { className: ["ico"], ariaHidden: "true" }, [text(match[1])]),
    h("div", {}, [...(remainder ? [text(remainder)] : []), ...rest]),
  ]);
}

/** 文本节点里没被解析的 **粗体** 补成 strong；只看单个文本节点，不跨行内元素。 */
function strandedStrong(node) {
  if (!node.children.some((child) => child.type === "text" && child.value.includes("**"))) return undefined;
  let changed = false;
  const children = node.children.flatMap((child) => {
    if (child.type !== "text") return [child];
    const parts = [];
    let last = 0;
    for (const match of child.value.matchAll(STRANDED_STRONG)) {
      if (match.index > last) parts.push(text(child.value.slice(last, match.index)));
      parts.push(h("strong", {}, [text(match[1])]));
      last = match.index + match[0].length;
    }
    if (!parts.length) return [child];
    changed = true;
    if (last < child.value.length) parts.push(text(child.value.slice(last)));
    return parts;
  });
  return changed ? h(node.tagName, node.properties ?? {}, children) : undefined;
}

/** 标题里手写的「2、」「3.1.」「一、」编号拆出来；原分隔符留在 .hn-sep 里，标题文字（锚点 slug）不变。 */
function splitHeadingNumber(node) {
  const [first, ...rest] = node.children;
  if (first?.type !== "text") return undefined;
  const match = HEADING_NUMBER.exec(first.value);
  if (!match) return undefined;
  const remainder = first.value.slice(match[0].length);
  return h(node.tagName, node.properties ?? {}, [
    h("span", { className: /\d/.test(match[2]) ? ["hn"] : ["hn", "hn-cjk"] }, [text(match[1] + match[2]), h("span", { className: ["hn-sep"] }, [text(match[3])])]),
    h("span", { className: ["ht"] }, [...(remainder ? [text(remainder)] : []), ...rest]),
  ]);
}

const PROSE_LANGUAGES = new Set(["md", "markdown"]);
const CJK = /[\u3400-\u9fff]/g;
/** @param {string} line 显示宽度：中文、全角字符算两列。 */
const columns = (line) => [...line].reduce((sum, char) => sum + (/[\u2e80-\u9fff\uff00-\uffef]/.test(char) ? 2 : 1), 0);

/**
 * 代码块里放的其实是一段话（Markdown，或者某一行是超过 100 列、至少 20 个汉字的长句，比如整段提示词）：
 * 这种块自动换行，否则后半句要横向滚动才读得到。
 * @param {string} lang @param {string[]} lines
 */
function isProseCode(lang, lines) {
  return PROSE_LANGUAGES.has(lang) || lines.some((line) => columns(line) > 100 && (line.match(CJK)?.length ?? 0) >= 20);
}

/** 超过这么多行的代码块带一个「展开」按钮；先露多少行由样式里的 --code-fold-lines 决定。 */
const FOLD_OVER = 80;

/**
 * Shiki 的 pre → 代码卡：顶栏（语言 / 行数 / 复制）+ 行号槽 + pre。换行的块不给行号（折行后对不上）。
 * 长代码块整块输出，只多一个隐藏的按钮：折起来是脚本的事，没有脚本时照样读得全。
 */
function toCodeCard(node) {
  const code = node.children.find((child) => child.type === "element" && child.tagName === "code");
  if (!code) return undefined;
  const props = node.properties ?? {};
  const className = [props.className, code.properties?.className].flat().filter(Boolean).join(" ");
  const lang = String(props.dataLanguage ?? /language-([\w-]+)/.exec(className)?.[1] ?? "plaintext").toLowerCase();
  const sourceLines = plainText(code).replace(/\n$/, "").split("\n");
  const lines = sourceLines.length;
  const wrap = isProseCode(lang, sourceLines);
  const long = lines > FOLD_OVER;
  const { style: _style, ...preProps } = props;
  return h("div", { className: ["code", ...(wrap ? ["code-wrap"] : []), ...(long ? ["code-long"] : [])], dataLang: lang }, [
    h("div", { className: ["code-bar"] }, [
      h("span", { className: ["code-lang"] }, [text(LANGUAGE_LABELS[lang] ?? lang)]),
      h("span", { className: ["code-lines"] }, [text(`${lines} 行`)]),
      h("button", { type: "button", className: ["code-copy"], ariaLabel: "复制代码", hidden: true }, [text("复制")]),
    ]),
    h("div", { className: ["code-body"] }, [
      ...(wrap ? [] : [h("div", { className: ["code-gutter"], ariaHidden: "true" }, [text(Array.from({ length: lines }, (_, i) => i + 1).join("\n"))])]),
      h("pre", preProps, node.children),
    ]),
    ...(long ? [h("button", { type: "button", className: ["code-fold"], ariaExpanded: "true", hidden: true }, [text(`展开全部 ${lines} 行`)])] : []),
  ]);
}

/** 表格外包一层：表格本身撑满正文宽度，放不下时由外层横向滚动。 */
function toTableWrap(node) {
  return h("div", { className: ["table-wrap"] }, [h("table", node.properties ?? {}, node.children)]);
}

/** @returns {HastPlugin} */
export function proseStructure() {
  return {
    name: "site-prose-structure",
    element: {
      filter: ["p", "li", "h2", "h3", "pre", "table"],
      visit(node, ctx) {
        if (node.tagName === "pre") return toCodeCard(node);
        if (node.tagName === "table") return toTableWrap(node);
        if (node.tagName === "li") return strandedStrong(node);
        if (node.tagName !== "p") return splitHeadingNumber(node);
        const parent = ctx.parent(node);
        if (parent?.type === "element" && parent.tagName === "blockquote" && !plainText(node).trim() && !node.children.some((c) => c.type === "element")) {
          ctx.removeNode(node);
          return undefined;
        }
        // 插件看到的兄弟节点都是改动前的树：图这一段把后面的手写图注收进 figcaption，图注那一段自己删掉。
        const index = ctx.indexOf(node);
        const siblings = parent?.children ?? [];
        const figure = toFigure(node, index === undefined ? undefined : neighbour(siblings, index, 1));
        if (figure) return figure;
        if (index !== undefined && captionContent(node) && soleImage(neighbour(siblings, index, -1))) {
          ctx.removeNode(node);
          return undefined;
        }
        const fixed = strandedStrong(node);
        return (parent?.type === "root" ? toCallout(fixed ?? node) : undefined) ?? fixed;
      },
    },
  };
}

/** @returns {HastPlugin} */
export function proseCjkSpacing() {
  return {
    name: "site-prose-cjk-spacing",
    text(node, ctx) {
      const inDocs = ctx.fileURL ? fileURLToPath(ctx.fileURL).replaceAll("\\", "/").includes("/src/content/docs/") : false;
      for (let parent = ctx.parent(node); parent && parent.type === "element"; parent = ctx.parent(parent)) {
        if (SKIP_TAGS.has(parent.tagName) || (inDocs && HEADING_TAGS.has(parent.tagName))) return;
      }
      const parent = ctx.parent(node);
      const index = ctx.indexOf(node);
      const siblings = parent?.children ?? [];
      const value = spacedTextValue(node.value, index ? siblings[index - 1] : undefined, index === undefined ? undefined : siblings[index + 1]);
      if (value !== node.value) ctx.setProperty(node, "value", value);
    },
  };
}
