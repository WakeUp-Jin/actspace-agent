import { pathToFileURL } from "node:url";
import { satteri } from "@astrojs/markdown-satteri";
import { describe, expect, it } from "vitest";
import { spaceCjk, spaceHastTree } from "../markdown/cjk-spacing.mjs";
import { codeLanguage } from "../markdown/code-language.mjs";
import { proseCjkSpacing, proseStructure } from "../markdown/prose-plugins.mjs";
import { actspacePaperTheme } from "../markdown/shiki-theme.mjs";

async function render(markdown: string, fileURL?: URL) {
  const renderer = await satteri({ mdastPlugins: [codeLanguage()], hastPlugins: [proseStructure(), proseCjkSpacing()] }).createRenderer({
    syntaxHighlight: "shiki",
    shikiConfig: { theme: actspacePaperTheme },
  });
  return renderer.render(markdown, { fileURL });
}

describe("CJK spacing", () => {
  it("spaces CJK next to Latin letters and digits, leaving punctuation alone", () => {
    expect(spaceCjk("用Bash工具跑了3次")).toBe("用 Bash 工具跑了 3 次");
    expect(spaceCjk("占50%的上下文")).toBe("占 50% 的上下文");
    expect(spaceCjk("已经有空格 Bash 工具，没问题。")).toBe("已经有空格 Bash 工具，没问题。");
  });

  it("spaces across inline element boundaries without touching code", () => {
    const tree = {
      type: "root",
      children: [
        { type: "text", value: "调用" },
        { type: "element", tagName: "code", properties: {}, children: [{ type: "text", value: "a中b" }] },
        { type: "text", value: "工具" },
      ],
    };
    spaceHastTree(tree);
    expect(tree.children.map((node) => ("value" in node ? node.value : node.children[0].value))).toEqual(["调用 ", "a中b", " 工具"]);
  });
});

describe("prose structure plugins", () => {
  it("turns image-only paragraphs into figures and emoji paragraphs into callouts", async () => {
    const { code } = await render("![流程图](https://example.com/a.png)\n\n💡 记得**保存**\n\n- 💡 列表里不转\n");
    expect(code).toContain('<figure><img src="https://example.com/a.png" alt="流程图"><figcaption>流程图</figcaption></figure>');
    expect(code).toContain('<div class="callout"><span class="ico" aria-hidden="true">💡</span><div>记得<strong>保存</strong></div></div>');
    expect(code).toContain("<li>💡 列表里不转</li>");
  });

  it("uses an italic paragraph right after an image as its caption instead of repeating the alt", async () => {
    const { code } = await render("![面板](https://example.com/a.png)\n\n*面板。左栏是**统计**。*\n\n*单独一段斜体不动*\n\n正文\n\n*正文后面的斜体也不动*\n");
    expect(code).toContain('<figure><img src="https://example.com/a.png" alt="面板"><figcaption>面板。左栏是<strong>统计</strong>。</figcaption></figure>');
    expect(code).not.toContain("<p><em>面板");
    expect(code).toContain("<p><em>单独一段斜体不动</em></p>");
    expect(code).toContain("<p><em>正文后面的斜体也不动</em></p>");
  });

  it("spaces blog headings but leaves docs headings (and their anchor slugs) untouched", async () => {
    const blog = await render("## Agent设计\n", pathToFileURL("src/content/blog/a.md"));
    expect(blog.code).toContain(">Agent 设计</h2>");
    const docs = await render("## Agent设计\n", pathToFileURL("src/content/docs/a.md"));
    expect(docs.code).toContain(">Agent设计</h2>");
  });

  it("splits manual heading numbers but keeps heading text and slugs", async () => {
    const { code, metadata } = await render("## 2、Agent设计\n\n## 产品理念\n", pathToFileURL("src/content/docs/a.md"));
    expect(code).toContain('<span class="hn">2<span class="hn-sep">、</span></span><span class="ht">Agent设计</span>');
    expect(metadata.headings.map((heading) => [heading.slug, heading.text])).toEqual([
      ["2agent设计", "2、Agent设计"],
      ["产品理念", "产品理念"],
    ]);
  });

  it("marks Chinese-numeral heading numbers so the blog can style them like digits", async () => {
    const { code, metadata } = await render("## 一、发现\n\n### 1.1、定义\n", pathToFileURL("src/content/blog/a.md"));
    expect(code).toContain('<span class="hn hn-cjk">一<span class="hn-sep">、</span></span><span class="ht">发现</span>');
    expect(code).toContain('<span class="hn">1.1<span class="hn-sep">、</span></span><span class="ht">定义</span>');
    expect(metadata.headings.map((heading) => heading.text)).toEqual(["一、发现", "1.1、定义"]);
  });

  it("recovers bold that CommonMark leaves as literal asterisks next to CJK punctuation", async () => {
    const { code } = await render("将**元信息（名称+描述）**加载到上下文中\n\n- 要**查找子目录，**这个才有效\n\n算式 2 ** 3 ** 4 不动，`a**b**c` 也不动\n");
    expect(code).toContain("<p>将<strong>元信息（名称+描述）</strong>加载到上下文中</p>");
    expect(code).toContain("<li>要<strong>查找子目录，</strong>这个才有效</li>");
    expect(code).toContain("算式 2 ** 3 ** 4 不动");
    expect(code).toContain("<code>a**b**c</code>");
  });

  it("wraps tables so the table can span the column while the wrapper scrolls", async () => {
    const { code } = await render("| 名称 | 说明 |\n| --- | --- |\n| a | **b** |\n");
    expect(code).toContain('<div class="table-wrap"><table>');
    expect(code.match(/<table/g)).toHaveLength(1);
    expect(code).toContain("<td><strong>b</strong></td>");
  });

  it("drops empty paragraphs inside blockquotes", async () => {
    const { code } = await render("> 第一段\n>\n> &nbsp;\n>\n> 第二段\n");
    expect(code.match(/<p>/g)).toHaveLength(2);
  });

  it("wraps highlighted code in a card with language, line count, hidden copy button and gutter", async () => {
    const { code } = await render("```ts\nconst a = 1;\nconst b = 2;\n```\n\n文字`code`文字\n");
    expect(code).toContain('<div class="code" data-lang="ts"><div class="code-bar"><span class="code-lang">TypeScript</span><span class="code-lines">2 行</span>');
    expect(code).toContain('<button type="button" class="code-copy" aria-label="复制代码" hidden>复制</button>');
    expect(code).toContain('<div class="code-gutter" aria-hidden="true">1\n2</div><pre class="astro-code actspace-paper"');
    expect(code).not.toMatch(/<pre[^>]*style=/);
    expect(code).toContain("const</span>");
    expect(code).toContain("文字 <code>code</code> 文字");
  });

  it("highlights fences whose language name is capitalised", async () => {
    const { code } = await render("```TypeScript\nconst a = 1;\n```\n\n```Plain\nmy-project/\n```\n");
    expect(code).toContain('<div class="code" data-lang="typescript"><div class="code-bar"><span class="code-lang">TypeScript</span>');
    expect(code).toContain("const</span>");
    expect(code).toContain('data-lang="text"><div class="code-bar"><span class="code-lang">Text</span>');
  });

  it("soft-wraps code blocks that hold prose and drops their line numbers", async () => {
    const sentence = "重要：避免使用此工具运行查找、搜索、读取、编辑这些命令，除非得到明确指示，或者已经确认专用工具无法完成你的任务，请优先使用对应的专用工具。";
    const { code } = await render(`\`\`\`markdown\n**短句**\n\`\`\`\n\n\`\`\`js\nconst prompt = "${sentence}";\n\`\`\`\n\n\`\`\`js\nconst url = "${"a".repeat(140)}";\n\`\`\`\n`);
    const cards = code.split(/(?=<div class="code(?: code-wrap)?" data-lang)/).filter((part) => part.startsWith("<div class=\"code"));
    expect(cards).toHaveLength(3);
    expect(cards[0]).toContain('<div class="code code-wrap" data-lang="markdown">');
    expect(cards[1]).toContain('<div class="code code-wrap" data-lang="js">');
    expect(cards[0]).not.toContain("code-gutter");
    expect(cards[1]).not.toContain("code-gutter");
    expect(cards[2]).toContain('<div class="code" data-lang="js">');
    expect(cards[2]).toContain("code-gutter");
  });

  it("gives code blocks over 80 lines a hidden expand button and leaves the code whole", async () => {
    const block = (count: number) => `\`\`\`ts\n${Array.from({ length: count }, (_, i) => `const line${i + 1} = ${i + 1};`).join("\n")}\n\`\`\`\n`;
    const { code } = await render(`${block(80)}\n${block(81)}`);
    const cards = code.split(/(?=<div class="code[^"]*" data-lang)/).filter((part) => part.startsWith("<div class=\"code"));
    expect(cards).toHaveLength(2);
    expect(cards[0]).toContain('<div class="code" data-lang="ts">');
    expect(cards[0]).not.toContain("code-fold");
    expect(cards[1]).toContain('<div class="code code-long" data-lang="ts">');
    expect(cards[1]).toContain('<button type="button" class="code-fold" aria-expanded="true" hidden>展开全部 81 行</button>');
    expect(cards[1]).toContain("line81");
  });
});
