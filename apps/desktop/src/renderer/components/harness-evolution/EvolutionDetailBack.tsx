import { ChevronLeft } from "lucide-react";
import { PlainButton } from "../ui/PlainButton";

/**
 * 详情页顶栏的左半边：「‹ Harness 自进化」，箭头和文字是同一个返回按钮（V2-03 §3.3）。
 * 单独一个小组件，顶栏左边怎么返回只在这里改。
 */
export function EvolutionDetailBack({ onBack }: { onBack: () => void }) {
  return (
    <PlainButton
      aria-label="返回 Harness 自进化"
      onClick={onBack}
      className="-ml-2 inline-flex shrink-0 items-center gap-1 rounded-act-xs py-1 pl-1 pr-2 text-act-sm text-text-muted transition-colors duration-(--motion-fast) hover:text-text-main"
    >
      <ChevronLeft size={18} aria-hidden="true" />
      <span className="whitespace-nowrap">Harness 自进化</span>
    </PlainButton>
  );
}
