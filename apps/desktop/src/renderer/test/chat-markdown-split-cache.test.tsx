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
