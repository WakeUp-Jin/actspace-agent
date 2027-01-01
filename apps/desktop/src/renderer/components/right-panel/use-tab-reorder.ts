import { useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { isImeKey } from "../ui/ime";
import { useAnnounce } from "../ui/LiveAnnouncer";

type Tab = { id: string; title: string; reorderable?: boolean };

export function useTabReorder(items: readonly Tab[], onReorder?: (fromId: string, toId: string) => void) {
  const movable = onReorder ? items.filter((tab) => tab.reorderable) : [];
  const order = movable.map((tab) => tab.id).join("\0");
  const cancel = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  const announce = useAnnounce();

  useLayoutEffect(() => () => cancel.current?.(), [order]);

  function move(from: number, to: number) {
    if (to === from || !movable[to] || !movable[from]) return;
    onReorder?.(movable[from].id, movable[to].id);
    announce(`${movable[from].title}已移到第 ${to + 1} 位`);
  }

  function moveByKey(event: KeyboardEvent, id: string) {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || isImeKey(event.nativeEvent)) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    if (cancel.current) return;
    const from = movable.findIndex((item) => item.id === id);
    move(from, from + (event.key === "ArrowLeft" ? -1 : 1));
  }

  function start(event: ReactPointerEvent<HTMLSpanElement>) {
    if (event.button !== 0 || event.ctrlKey || cancel.current || !(event.target instanceof Element)) return;
    suppressClick.current = false;
    if (event.target.closest("button:not([role=tab])")) return;
    const source = event.currentTarget;
    const row = source.parentElement!;
    const { pointerId, clientX: startX } = event;
    const capture = event.target.closest("[role=tab]") ?? source;
    const controller = new AbortController();
    const { signal } = controller;
    let drag: ReturnType<typeof startDrag> | undefined;

    function finish(commit: boolean) {
      controller.abort();
      cancel.current = null;
      if (capture.hasPointerCapture?.(pointerId)) capture.releasePointerCapture(pointerId);
      drag?.end(commit);
    }

    const abort = () => finish(false);
    cancel.current = abort;
    capture.setPointerCapture?.(pointerId);
    capture.addEventListener("lostpointercapture", abort, { signal });
    window.addEventListener("blur", abort, { signal });
    window.addEventListener("pointercancel", (e) => { if (e.pointerId === pointerId) abort(); }, { signal });
    window.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !drag) return;
      e.preventDefault();
      e.stopPropagation();
      abort();
    }, { signal, capture: true });
    window.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pointerId) return;
      if (!drag && Math.abs(e.clientX - startX) < 4) return;
      suppressClick.current = true;
      drag ??= startDrag(row, source, startX, move);
      drag.update(e.clientX);
    }, { signal });
    window.addEventListener("pointerup", (e) => { if (e.pointerId === pointerId) finish(true); }, { signal });
  }

  function afterDrag(event: MouseEvent) {
    if (suppressClick.current && event.detail > 0) {
      event.preventDefault();
      event.stopPropagation();
      suppressClick.current = false;
    }
  }

  return { enabled: movable.length > 1, start, moveByKey, afterDrag };
}

// 越过相邻标签的中线时让位。只在拖动开始时量一次布局，之后每帧最多移动六个常用标签，松手才修改顺序。
function startDrag(row: HTMLElement, source: HTMLElement, startX: number, move: (from: number, to: number) => void) {
  const tabs = Array.from(row.querySelectorAll<HTMLElement>("[data-reorderable]"), (node) => ({ node, rect: node.getBoundingClientRect() }));
  const from = tabs.findIndex(({ node }) => node === source);
  const rect = tabs[from].rect;
  const first = tabs[0].rect;
  const last = tabs[tabs.length - 1].rect;
  const stride = rect.width + (tabs[1].rect.left - first.right);
  const bounds = row.getBoundingClientRect();
  const initial = row.scrollLeft;
  const limit = Math.max(0, Math.ceil(last.right - bounds.right + initial));
  let frame = 0;
  let to = from;
  source.dataset.dragging = "";
  for (const { node } of tabs) if (node !== source) node.dataset.shifting = "";

  function update(x: number) {
    cancelAnimationFrame(frame);
    const edge = Math.min(24, bounds.width / 4);
    const before = row.scrollLeft;
    const left = bounds.left + edge - x;
    const right = x - bounds.right + edge;
    if (left > 0 && before > 0) row.scrollLeft = Math.max(0, before - Math.min(12, Math.ceil(left)));
    if (right > 0 && before < limit) row.scrollLeft = Math.min(limit, before + Math.min(12, Math.ceil(right)));
    // 缩放后 scrollLeft 和元素边界可能有小数差，实际滚动停止时不再申请帧。
    const offset = row.scrollLeft;
    if (offset !== before) frame = requestAnimationFrame(() => update(x));
    const delta = Math.max(first.left - rect.left, Math.min(last.right - rect.right, x - startX + offset - initial));
    source.style.translate = `${delta}px`;
    to = from;
    tabs.forEach(({ node, rect: other }, index) => {
      if (index === from) return;
      const middle = other.left + other.width / 2;
      const shiftRight = index < from && rect.left + delta < middle;
      const shiftLeft = index > from && rect.right + delta > middle;
      if (shiftRight) to = Math.min(to, index);
      if (shiftLeft) to = index;
      node.style.translate = shiftRight ? `${stride}px` : shiftLeft ? `${-stride}px` : "";
    });
  }

  function end(commit: boolean) {
    cancelAnimationFrame(frame);
    delete source.dataset.dragging;
    for (const { node } of tabs) {
      delete node.dataset.shifting;
      node.style.translate = "";
    }
    if (commit) move(from, to);
    else row.scrollLeft = initial;
  }

  return { update, end };
}
