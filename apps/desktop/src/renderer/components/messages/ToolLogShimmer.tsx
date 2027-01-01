import { createContext, useContext } from "react";

export const ToolShimmerMode = createContext<"default" | "continuous" | "off">("default");

// 折叠、展开和切换动作都会重建扫光层。让遮罩和反向移动的文字共用文档时间轴，避免从头闪一下。
function syncSweep(node: HTMLSpanElement | null) {
  if (!node) return;
  for (const animation of node.getAnimations?.({ subtree: true }) ?? []) animation.startTime = 0;
}

/**
 * 运行中文字的扫光层，放在带 `tool-log-text-running` 的文字 span 里（样式见 styles/base.css）。
 * 本身没有文字节点：文字由 CSS `content: attr(data-shimmer-text)` 画出，辅助技术与 `getByText` 都看不到它。
 * 这样扫光只靠 transform 在合成层上移动，不再每帧重绘 `background-clip: text` 的渐变。
 */
export function ToolLogShimmer({ text }: { text: string }) {
  const mode = useContext(ToolShimmerMode);
  if (mode === "off") return null;
  if (mode === "continuous") {
    return <span ref={syncSweep} className="tool-log-shimmer tool-log-shimmer-continuous" aria-hidden="true" data-shimmer-text={text} />;
  }
  return <span className="tool-log-shimmer" aria-hidden="true" data-shimmer-text={text} />;
}
