import type { MessageBlock } from "@actspace/shared";
import { useLayoutEffect, useRef, useState } from "react";
import { Pressable } from "../../../ui/Pressable";

type UserBlock = Extract<MessageBlock, { kind: "user" }>;
const FOLD_LINES = 6;

/**
 * 气泡文字：没写文字、只发了附件或回复批注时写「N 个附件」「N 条批注」，不出空气泡。
 * Web 还不显示批注本身，所以只给数量。
 */
export function userBubbleText(block: UserBlock): string {
  if (block.content) return block.content;
  const attachments = block.attachments?.length ?? 0;
  if (attachments > 0) return `${attachments} 个附件`;
  const annotations = block.responseAnnotations?.length ?? 0;
  return annotations > 0 ? `${annotations} 条批注` : "";
}

/** 右侧浅灰底卡片，圆角 12；超过 6 行折叠，「展开 / 收起」。 */
export function UserBubble({ block }: { readonly block: UserBlock }) {
  const text = userBubbleText(block);
  const area = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const explicit = text.split("\n").length > FOLD_LINES;
  // 折叠时内容被截断（scrollHeight 大于可见高度）说明超过 6 行，包含自动换行的情况。
  useLayoutEffect(() => {
    const element = area.current;
    if (element && !open) setOverflow(element.scrollHeight > element.clientHeight + 1);
  }, [text, open]);
  const long = block.content ? explicit || overflow : false;
  if (!block.content) return <div className="user-bubble user-bubble-meta anim-rise">{text}</div>;
  return (
    <div className="user-bubble anim-rise">
      <div ref={area} className="user-text" data-clamp={open ? undefined : true}>{text}</div>
      {long ? <Pressable className="user-fold hit w-auto" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? "收起" : "展开"}</Pressable> : null}
    </div>
  );
}
