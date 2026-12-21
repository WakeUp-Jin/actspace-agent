import { useContext, type ComponentPropsWithoutRef } from "react";
import type { Components } from "react-markdown";
import { HeadingOffsetContext, IdPrefixContext } from "./contexts";
import { MarkdownPre } from "./CodeBlock";
import { InlineCode } from "./InlineCode";
import { MarkdownImage } from "./MarkdownImage";
import { MarkdownLink } from "./MarkdownLink";
import { MarkdownTable } from "./MarkdownTable";
import { STREAM_FADE_TAG, STREAM_TAIL_TAG } from "./rehype-stream-tail";
import { StreamFade, StreamTailSlot } from "./StreamTail";

type WithNode<T> = T & { node?: unknown };

// 读屏软件认的标题级别最深到六级，再深的并到六级。
const DEEPEST_HEADING_LEVEL = 6;

/** 这个标题要报给读屏软件的级别；所在位置不要求往下排时是 undefined，级别由标签决定。 */
function useHeadingLevel(depth: number): number | undefined {
  const offset = useContext(HeadingOffsetContext);
  return offset > 0 ? Math.min(DEEPEST_HEADING_LEVEL, depth + offset) : undefined;
}

/** 脚注区标题的 id 是固定的 `footnote-label`，这里补上这条回复的前缀，和引用的 aria-describedby 对得上。 */
function FootnoteHeading({ node: _node, id, ...props }: WithNode<ComponentPropsWithoutRef<"h2">>) {
  const prefix = useContext(IdPrefixContext);
  const level = useHeadingLevel(2);
  const scopedId = id === "footnote-label" ? `${prefix}footnote-label` : id;
  return level === undefined ? <h2 {...props} id={scopedId} /> : <h2 {...props} id={scopedId} aria-level={level} />;
}

/** 标签不变（`markdown.css` 按标签给样式），只用 `aria-level` 改报给读屏软件的级别。 */
function leveledHeading(Tag: "h1" | "h3" | "h4" | "h5" | "h6", depth: number) {
  return function MarkdownHeading({ node: _node, ...props }: WithNode<ComponentPropsWithoutRef<"h1">>) {
    const level = useHeadingLevel(depth);
    return level === undefined ? <Tag {...props} /> : <Tag {...props} aria-level={level} />;
  };
}

/** 每块自己生成的脚注区不显示：整条回复的脚注区在最后单独渲染一次。 */
function HiddenFootnotes({ node: _node, ...props }: WithNode<ComponentPropsWithoutRef<"section">>) {
  return (props as Record<string, unknown>)["data-footnotes"] === undefined ? <section {...props} /> : null;
}

/** 都是模块级常量：components 必须是稳定引用，否则平滑输出的每一帧所有块都重新渲染。 */
const SHARED: Components = {
  a: MarkdownLink as Components["a"],
  pre: MarkdownPre as Components["pre"],
  code: InlineCode as Components["code"],
  img: MarkdownImage as Components["img"],
  table: MarkdownTable as Components["table"],
  h1: leveledHeading("h1", 1) as Components["h1"],
  h2: FootnoteHeading as Components["h2"],
  h3: leveledHeading("h3", 3) as Components["h3"],
  h4: leveledHeading("h4", 4) as Components["h4"],
  h5: leveledHeading("h5", 5) as Components["h5"],
  h6: leveledHeading("h6", 6) as Components["h6"],
  // rehype-stream-tail 的占位元素（不是 HTML 标签，hast-util-to-jsx-runtime 按名字查这里）。
  ...({ [STREAM_TAIL_TAG]: StreamTailSlot, [STREAM_FADE_TAG]: StreamFade } as Components),
};

export const BLOCK_COMPONENTS: Components = { ...SHARED, section: HiddenFootnotes as Components["section"] };
export const FOOTNOTE_COMPONENTS: Components = SHARED;
