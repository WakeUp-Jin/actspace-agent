import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// 数「为了切块把整条回复解析一遍」发生了几次：markdown-blocks.ts 用 fromMarkdown 找顶层块的边界，
// 每块渲染时还会各自解析，那一遍走的是 remark，不经过这里。
const splitParseSpy = vi.hoisted(() => vi.fn());
vi.mock("mdast-util-from-markdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("mdast-util-from-markdown")>();
  return { ...actual, fromMarkdown: (...args: Parameters<typeof actual.fromMarkdown>) => { splitParseSpy(); return actual.fromMarkdown(...args); } };
});

import { MarkdownProse } from "../components/messages/MarkdownProse";
import { clearSettledSplitCache } from "../components/messages/markdown-blocks";
import { ReplyStreamingContext } from "../components/messages/reply-streaming-context";

const TURNS = 40;
const reply = (index: number) => [`## 第 ${index} 轮的结论`, "", `先看 \`file-${index}.ts\`，有 ${index % 5 + 1} 处要改。`, "", "- 第一处", "- 第二处", "", "```ts", `const value${index} = ${index};`, "```"].join("\n");
const session = () => <>{Array.from({ length: TURNS }, (_, index) => <MarkdownProse key={index} content={reply(index)} />)}</>;

beforeEach(() => {
  clearSettledSplitCache();
  splitParseSpy.mockClear();
});

describe("写完的回复的分块缓存", () => {
  it("切回打开过的会话时，每条回复不再为了切块整条解析一遍", () => {
    const first = render(session());
    const text = first.container.textContent;
    expect(first.container.querySelectorAll("h2")).toHaveLength(TURNS);
    expect(splitParseSpy).toHaveBeenCalledTimes(TURNS);
    first.unmount();

    const second = render(session());
    expect(splitParseSpy).toHaveBeenCalledTimes(TURNS);
    expect(second.container.textContent).toBe(text);
    second.unmount();

    // 没见过的内容照常解析。
    render(<MarkdownProse content={reply(TURNS)} />);
    expect(splitParseSpy).toHaveBeenCalledTimes(TURNS + 1);
  });

  it("正在写的回复每次解析的半截内容不进缓存", () => {
    const content = reply(0);
    const writing = render(<ReplyStreamingContext.Provider value={true}><MarkdownProse content={content} /></ReplyStreamingContext.Provider>);
    expect(splitParseSpy).toHaveBeenCalledTimes(1);
    writing.unmount();

    render(<MarkdownProse content={content} />);
    expect(splitParseSpy).toHaveBeenCalledTimes(2);
  });
});

describe("切回会话时复用普通块的解析树", () => {
  it("相同正文重新挂载不再解析，最近的普通块有总量上限", async () => {
    const { processorCreations } = await import("../components/messages/markdown/processor");
    const content = "## 复用普通段落\n\n这是一个 **稳定的** 段落。";
    const first = render(<MarkdownProse content={content} />);
    const html = first.container.innerHTML;
    first.unmount();
    const count = processorCreations();
    const second = render(<MarkdownProse content={content} />);
    expect(second.container.innerHTML).toBe(html);
    expect(processorCreations()).toBe(count);
    second.unmount();
    const flood = render(<MarkdownProse content={Array.from({ length: 300 }, (_, i) => "不同的普通段落 " + i).join("\n\n")} />);
    flood.unmount();
    const before = processorCreations();
    render(<MarkdownProse content={content} />);
    expect(processorCreations()).toBeGreaterThan(before);
  });

  it("重复正文的脚注仍指向各自的回复", () => {
    const content = "一条脚注[^x]\n\n[^x]: 说明";
    const view = render(<><MarkdownProse content={content} /><MarkdownProse content={content} /></>);
    const ids = Array.from(view.container.querySelectorAll(".markdown-prose")).map(reply => {
      const href = reply.querySelector("sup a")?.getAttribute("href");
      expect(href).toBeTruthy();
      expect(Array.from(reply.querySelectorAll("li")).some(item => "#" + item.id === href)).toBe(true);
      return href;
    });
    expect(new Set(ids).size).toBe(2);
  });
});
