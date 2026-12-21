import { describe, expect, it } from "vitest";
import { createDocsSearch, highlightParts, plainLine, splitSections, type SearchDoc } from "../docs-search";

describe("docs search index", () => {
  it("reduces a Markdown line to searchable text", () => {
    expect(plainLine("- 用**上下文面板**看 `/compact` 和[执行轨迹](../agent-turn/#记录)")).toBe("用上下文面板看 /compact 和执行轨迹");
    expect(plainLine("![面板截图](../a.png)")).toBe("面板截图");
    expect(plainLine("| 名称 | 说明 |")).toBe("名称 说明");
    expect(plainLine("| --- | :-: |")).toBe("");
    expect(plainLine('<figure class="shot"><b>图</b> a < b</figure>')).toBe("图 a < b");
  });

  it("splits a document by headings, keeps code, and ignores headings inside fences", () => {
    const body = "开头一段。\n\n## 何时压缩\n\n正文 A\n\n```sh\n# 不是标题\npnpm test\n```\n\n### `Bash` 工具\n\n正文 B\n\n## 何时压缩\n\n第二个同名小节";
    const headings = [
      { slug: "何时压缩", text: "何时压缩" },
      { slug: "bash-工具", text: "Bash 工具" },
      { slug: "何时压缩-1", text: "何时压缩" },
    ];
    expect(splitSections(body, headings)).toEqual([
      { heading: "", anchor: "", text: "开头一段。" },
      { heading: "何时压缩", anchor: "何时压缩", text: "正文 A # 不是标题 pnpm test" },
      { heading: "Bash 工具", anchor: "bash-工具", text: "正文 B" },
      { heading: "何时压缩", anchor: "何时压缩-1", text: "第二个同名小节" },
    ]);
  });
});

describe("docs search", () => {
  const docs: SearchDoc[] = [
    {
      title: "上下文与压缩",
      group: "模型与上下文",
      description: "查看模型本轮能看到的内容。",
      url: "/docs/context/",
      sections: [
        { heading: "", anchor: "", text: "模型每次请求看到的上下文。" },
        { heading: "何时压缩", anchor: "何时压缩", text: "长任务里用 /compact 把较早内容整理为摘要。" },
      ],
    },
    {
      title: "Bash 与后台任务",
      group: "工具与执行",
      description: "让 Agent 执行命令。",
      url: "/docs/bash/",
      sections: [{ heading: "长任务在后台运行", anchor: "长任务在后台运行", text: "命令结束时会自动通知 Agent，上下文压缩后仍能读到输出。" }],
    },
  ];
  const search = createDocsSearch(docs);

  it("ranks title matches first, then headings, then body text", () => {
    expect(search("压缩").map((hit) => [hit.title, hit.heading, hit.url])).toEqual([
      ["上下文与压缩", "", "/docs/context/"],
      ["上下文与压缩", "何时压缩", `/docs/context/#${encodeURIComponent("何时压缩")}`],
      ["Bash 与后台任务", "长任务在后台运行", `/docs/bash/#${encodeURIComponent("长任务在后台运行")}`],
    ]);
  });

  it("does not repeat a document for its untitled opening section", () => {
    expect(search("上下文").filter((hit) => hit.title === "上下文与压缩").map((hit) => hit.heading)).toEqual([""]);
    expect(search("每次请求").map((hit) => [hit.title, hit.heading, hit.url])).toEqual([["上下文与压缩", "", "/docs/context/"]]);
  });

  it("requires every term, ignores case, and returns nothing for blank queries", () => {
    expect(search("BASH 命令").map((hit) => hit.url)).toEqual(["/docs/bash/"]);
    expect(search("compact 摘要")[0]?.heading).toBe("何时压缩");
    expect(search("压缩 不存在的词")).toEqual([]);
    expect(search("   ")).toEqual([]);
  });

  it("cuts a snippet around the first match without starting inside a Latin word", () => {
    const long = createDocsSearch([{ ...docs[0]!, title: "甲", description: "乙", sections: [{ heading: "丙", anchor: "", text: `${"前文".repeat(30)} autocompact 之后触发压缩，${"后文".repeat(60)}` }] }]);
    const [hit] = long("压缩");
    expect(hit?.snippet.startsWith("…")).toBe(true);
    expect(hit?.snippet.endsWith("…")).toBe(true);
    expect(hit?.snippet).toContain("触发压缩");
    expect(hit?.snippet).not.toMatch(/^…[a-z]+compact/);
    expect(hit?.url).toBe("/docs/context/");
  });

  it("splits text into highlighted and plain parts", () => {
    expect(highlightParts("上下文压缩与 Compact", ["压缩", "compact"])).toEqual([
      { text: "上下文", hit: false },
      { text: "压缩", hit: true },
      { text: "与 ", hit: false },
      { text: "Compact", hit: true },
    ]);
    expect(highlightParts("没有命中", ["压缩"])).toEqual([{ text: "没有命中", hit: false }]);
  });
});
