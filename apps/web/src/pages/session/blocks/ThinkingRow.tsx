import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { Pressable } from "../../../ui/Pressable";
import { cn } from "../../../ui/cn";

/** 思考：「思考过程」（进行中「思考中」并扫光）+ 最多 4 行摘要，点开看全部。 */
export function ThinkingRow({ content, running }: { readonly content: string; readonly running: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable className="block" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span className="tl">
        <span className={cn("tl-verb", running && "shimmer-text")}>{running ? "思考中" : "思考过程"}</span>
        <ChevronRight size={14} aria-hidden className={cn("transition-transform duration-(--motion-fast)", open && "rotate-90")} />
      </span>
      {content ? <span className="tl-think-text block" data-clamp={open ? undefined : true}>{content}</span> : null}
    </Pressable>
  );
}
