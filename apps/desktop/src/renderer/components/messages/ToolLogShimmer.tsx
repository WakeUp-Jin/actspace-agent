import { createContext, useContext, useLayoutEffect, useRef } from "react";

export const ToolShimmerMode = createContext<"default" | "continuous" | "off">("default");
export const SpaceShimmerPaused = createContext(false);

function ContinuousShimmer({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const layer = ref.current;
    const label = layer?.parentElement;
    if (!layer || !label) return;

    // 观察静止的底字。扫光层本身会移动，离屏时还要用 hidden 一并撤掉它和伪元素的动画。
    let inView = typeof IntersectionObserver === "undefined";
    const update = () => {
      const hidden = !inView || document.hidden;
      if (layer.hidden === hidden) return;
      layer.hidden = hidden;
      if (hidden) return;
      // 返回视口、折叠或展开时都对齐文档时间轴，避免两层错位或从头闪一下。
      for (const animation of layer.getAnimations?.({ subtree: true }) ?? []) animation.startTime = 0;
    };
    const observer = inView ? null : new IntersectionObserver((entries) => {
      const entry = entries.at(-1);
      if (!entry || !layer.isConnected) return;
      inView = entry.isIntersecting && entry.intersectionRatio > 0;
      update();
    }, { threshold: Number.EPSILON }); // 仅与边界接触时面积为零，重新露出一个像素也要收到通知。
    observer?.observe(label);
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return <span ref={ref} hidden className="tool-log-shimmer tool-log-shimmer-continuous" aria-hidden="true" data-shimmer-text={text} />;
}

/**
 * 运行中文字的扫光层，放在带 `tool-log-text-running` 的文字 span 里（样式见 styles/base.css）。
 * 本身没有文字节点：文字由 CSS `content: attr(data-shimmer-text)` 画出，辅助技术与 `getByText` 都看不到它。
 * 这样扫光只靠 transform 在合成层上移动，不再每帧重绘 `background-clip: text` 的渐变。
 */
export function ToolLogShimmer({ text }: { text: string }) {
  const mode = useContext(ToolShimmerMode);
  const paused = useContext(SpaceShimmerPaused);
  if (mode === "off") return null;
  if (mode === "continuous") return paused ? null : <ContinuousShimmer text={text} />;
  return <span className="tool-log-shimmer" aria-hidden="true" data-shimmer-text={text} />;
}
