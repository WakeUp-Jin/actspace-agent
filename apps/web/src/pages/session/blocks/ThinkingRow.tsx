import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { Pressable } from "../../../ui/Pressable";
import { cx } from "../../../ui/cx";

/** 思考：「思考」+ 最多 4 行摘要，点开看全部；进行中扫光。title 来自共享选择器，是英文，不显示。 */
export function ThinkingRow({ content, running }: { readonly title?: string; readonly content: string; readonly running: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable className="block" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span className="tl">
        <span className={cx("tl-verb", running && "shimmer-text")}>思考</span>
        <ChevronRight size={14} aria-hidden className={cx("transition-transform duration-(--motion-fast)", open && "rotate-90")} />
      </span>
      {content ? <span className="tl-think-text block" data-clamp={open ? undefined : true}>{content}</span> : null}
    </Pressable>
  );
}
