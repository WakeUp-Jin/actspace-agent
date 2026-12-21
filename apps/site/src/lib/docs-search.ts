// 文档搜索：构建时把每篇文档按小节拆成纯文本索引（/docs/search-index.json），
// 浏览器里第一次打开搜索框才下载，匹配就是不分大小写的子串查找，中文不需要分词。

export interface SearchSection {
  /** 小节标题；文档开头、第一个标题之前的那段是空串。 */
  heading: string;
  /** 小节锚点，没有则是空串。 */
  anchor: string;
  text: string;
}

export interface SearchDoc {
  title: string;
  group: string;
  description: string;
  url: string;
  sections: SearchSection[];
}

export interface SearchHit {
  url: string;
  title: string;
  group: string;
  /** 命中的小节标题；命中整篇文档时是空串。 */
  heading: string;
  snippet: string;
  score: number;
}

export interface HighlightPart {
  text: string;
  hit: boolean;
}

interface RenderedHeading {
  slug: string;
  text: string;
}

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^#{1,6}\s+(.*?)\s*#*\s*$/;
const SNIPPET_BEFORE = 24;
const SNIPPET_LENGTH = 96;
const MAX_HITS_PER_DOC = 3;

/** 去掉 HTML 标签。逐字符扫，不用正则替换（成对的多字符模式用正则删不干净）。 */
function dropTags(line: string): string {
  let text = "";
  let inTag = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (!inTag && char === "<" && /[a-zA-Z/!]/.test(line[i + 1] ?? "")) inTag = true;
    else if (inTag && char === ">") inTag = false;
    else if (!inTag) text += char;
  }
  return text;
}

/** 一行 Markdown → 能搜的纯文本：图片和链接只留文字，去掉强调、表格线、列表和引用标记。 */
export function plainLine(line: string): string {
  return dropTags(line)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/^\s*>+\s?/, "")
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/, "")
    .replace(/\*+|`+/g, "")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 按标题把正文拆成小节；锚点按标题文字依次对上渲染结果里的 slug，对不上的小节不带锚点。 */
export function splitSections(body: string, headings: RenderedHeading[]): SearchSection[] {
  const sections: SearchSection[] = [{ heading: "", anchor: "", text: "" }];
  const squash = (value: string) => value.replace(/\s+/g, "");
  let inFence = false;
  let cursor = 0;
  for (const line of body.split("\n")) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    const title = inFence ? undefined : HEADING.exec(line)?.[1];
    if (title === undefined) {
      const text = inFence ? line.trim() : plainLine(line);
      if (text) {
        const current = sections.at(-1)!;
        current.text += current.text ? ` ${text}` : text;
      }
      continue;
    }
    const heading = plainLine(title);
    const found = headings.findIndex((item, index) => index >= cursor && squash(item.text) === squash(heading));
    if (found >= 0) cursor = found + 1;
    sections.push({ heading, anchor: found >= 0 ? headings[found]!.slug : "", text: "" });
  }
  return sections.filter((section) => section.heading || section.text);
}

/** 关键词周围的一小段文字。 */
function snippetAround(text: string, lowered: string, terms: string[]): string {
  const first = Math.min(...terms.map((term) => lowered.indexOf(term)).filter((index) => index >= 0), text.length);
  let start = first >= text.length ? 0 : Math.max(0, first - SNIPPET_BEFORE);
  // 不从英文单词中间起头
  while (start > 0 && start < first && /\w/.test(text[start - 1]!) && /\w/.test(text[start]!)) start++;
  const end = Math.min(text.length, start + SNIPPET_LENGTH);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

/** 预处理一次索引，返回查询函数。多个词之间是「都要出现」。 */
export function createDocsSearch(docs: SearchDoc[]): (query: string, limit?: number) => SearchHit[] {
  const prepared = docs.map((doc, order) => ({
    doc,
    order,
    title: doc.title.toLowerCase(),
    description: doc.description.toLowerCase(),
    sections: doc.sections.map((section) => ({
      section,
      heading: section.heading.toLowerCase(),
      text: section.text.toLowerCase(),
    })),
  }));

  return (query, limit = 12) => {
    const terms = searchTerms(query);
    if (!terms.length) return [];
    const hits: (SearchHit & { order: number })[] = [];
    for (const { doc, order, title, description, sections } of prepared) {
      const inTitle = terms.every((term) => title.includes(term));
      const base = { title: doc.title, group: doc.group, order };
      const found: (SearchHit & { order: number })[] = [];
      if (inTitle || terms.every((term) => title.includes(term) || description.includes(term))) {
        found.push({ ...base, url: doc.url, heading: "", snippet: doc.description, score: inTitle ? 100 : 60 });
      }
      for (const { section, heading, text } of sections) {
        // 开头那段没有标题，结果会显示成文档标题；文档本身已经命中时不再重复出一条。
        if (!section.heading && found.length) continue;
        if (!terms.every((term) => heading.includes(term) || text.includes(term))) continue;
        const inHeading = terms.every((term) => heading.includes(term));
        found.push({
          ...base,
          url: section.anchor ? `${doc.url}#${encodeURIComponent(section.anchor)}` : doc.url,
          heading: section.heading,
          snippet: snippetAround(section.text, text, terms),
          // 标题里有这个词的文档，它的小节也排在别的文档正文命中之前。
          score: (inHeading ? 40 : 10) + (inTitle ? 30 : 0),
        });
      }
      found.sort((left, right) => right.score - left.score);
      hits.push(...found.slice(0, MAX_HITS_PER_DOC));
    }
    return hits
      .sort((left, right) => right.score - left.score || left.order - right.order)
      .slice(0, limit)
      .map(({ order: _order, ...hit }) => hit);
  };
}

export function searchTerms(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
}

/** 把文字按关键词切开，命中的部分由调用方包成 mark。 */
export function highlightParts(text: string, terms: string[]): HighlightPart[] {
  const lowered = text.toLowerCase();
  const parts: HighlightPart[] = [];
  let index = 0;
  while (index < text.length) {
    let next = -1;
    let length = 0;
    for (const term of terms) {
      const at = lowered.indexOf(term, index);
      if (at >= 0 && (next < 0 || at < next || (at === next && term.length > length))) {
        next = at;
        length = term.length;
      }
    }
    if (next < 0) break;
    if (next > index) parts.push({ text: text.slice(index, next), hit: false });
    parts.push({ text: text.slice(next, next + length), hit: true });
    index = next + length;
  }
  if (index < text.length) parts.push({ text: text.slice(index), hit: false });
  return parts;
}
