import { useEffect, useState } from "react";

/** 软键盘弹出时输入坞上移，菜单只能使用剩下的可视高度。 */
export function useVisualViewportOffset() {
  const [size, setSize] = useState<{ offset: number; height?: number }>({ offset: 0 });
  useEffect(() => {
    const viewport = typeof window !== "undefined" ? window.visualViewport : null;
    if (!viewport) return;
    const update = () => {
      const height = Math.floor(viewport.height);
      const offset = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
      setSize(previous => previous.height === height && previous.offset === offset ? previous : { height, offset });
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => { viewport.removeEventListener("resize", update); viewport.removeEventListener("scroll", update); };
  }, []);
  return size;
}
