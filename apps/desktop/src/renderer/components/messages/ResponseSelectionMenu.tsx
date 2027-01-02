import { MessageSquarePlus } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { COMPOSER_REFERENCE_LIMITS, codePointLength, type ResponseAnnotationReference } from "@actspace/shared";
import { Button } from "../ui/Button";
import { Popover, PopoverAnchor, PopoverContent } from "../ui/Popover";
import { collectAnnotatableText, createAnnotationDraft, rangeToOffsets } from "./response-annotation-text";

type TextQuote = { canQuote: (messageId: string) => boolean; append: (text: string) => void };
type MenuState = {
  action: { kind: "annotation"; draft: ResponseAnnotationReference } | { kind: "text"; messageId: string; text: string };
  /** 选区最后一行的矩形：菜单挂在它右下方。 */
  anchor: { top: number; bottom: number; right: number };
};

const MENU_GAP_PX = 6;
const VIEWPORT_MARGIN_PX = 12;

function closestReply(node: Node): HTMLElement | null {
  const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
  return element?.closest<HTMLElement>("[data-assistant-message-id]") ?? null;
}

function lastLineRect(range: Range): DOMRect {
  const rects = typeof range.getClientRects === "function" ? Array.from(range.getClientRects()).filter((rect) => rect.width > 0) : [];
  return rects[rects.length - 1] ?? range.getBoundingClientRect();
}

/** 当前选区能否批注：起终点在同一条可批注回复内、映射得到偏移、且不超长。 */
function readSelection(container: HTMLElement | null, canAnnotate: (messageId: string) => boolean, textQuote?: TextQuote): MenuState | null {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const reply = closestReply(range.startContainer);
  if (!reply || !container?.contains(reply) || reply !== closestReply(range.endContainer)) return null;
  const messageId = reply.dataset.assistantMessageId;
  if (!messageId) return null;
  const annotate = canAnnotate(messageId);
  if (!annotate && !textQuote?.canQuote(messageId)) return null;
  const root = reply.querySelector<HTMLElement>("[data-annotation-root]");
  if (!root) return null;
  const model = collectAnnotatableText(root);
  const offsets = rangeToOffsets(model, range, root);
  if (!offsets) return null;
  const text = model.text.slice(offsets.start, offsets.end);
  if (codePointLength(text) > COMPOSER_REFERENCE_LIMITS.maxSelectedTextCodePoints) return null;
  const rect = lastLineRect(range);
  return {
    action: annotate
      ? { kind: "annotation", draft: createAnnotationDraft(model, offsets.start, offsets.end, messageId) }
      : { kind: "text", messageId, text },
    anchor: { top: rect.top, bottom: rect.bottom, right: rect.right },
  };
}

/**
 * 回复选区末尾的「添加到对话」菜单。整个会话只挂一个实例：
 * 拖选过程中不出现，松开鼠标或用键盘扩选后才评估；选区清空、Escape、滚动时关闭。
 * 定位和 Escape 交给 Popover：挂在选区最后一行右下方，下方放不下时翻到上方，水平方向限制在视口内。
 * 打开时不移动焦点，否则会打断键盘扩选。
 */
export function ResponseSelectionMenu({
  scrollContainerRef,
  canAnnotate,
  onAddAnnotation,
  textQuote,
}: {
  textQuote?: TextQuote;
  scrollContainerRef: RefObject<HTMLElement | null>;
  canAnnotate: (messageId: string) => boolean;
  onAddAnnotation: (annotation: ResponseAnnotationReference) => void;
}) {
  const [state, setState] = useState<MenuState | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // 选区最后一行右端的一条竖线作为锚点。
  const anchorRef = useRef({ getBoundingClientRect: () => new DOMRect() });
  if (state) {
    const { top, bottom, right } = state.anchor;
    anchorRef.current = { getBoundingClientRect: () => new DOMRect(right, top, 0, bottom - top) };
  }

  useEffect(() => {
    let frame: number | null = null;
    let dragging = false;
    const evaluate = () => {
      frame = null;
      setState(readSelection(scrollContainerRef.current, canAnnotate, textQuote));
    };
    const schedule = () => {
      if (frame === null) frame = window.requestAnimationFrame(evaluate);
    };
    const close = () => setState(null);
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node | null)) return;
      dragging = true;
      close();
    };
    const handlePointerUp = () => {
      if (!dragging) return;
      dragging = false;
      schedule();
    };
    const handleSelectionChange = () => {
      if (dragging) return;
      // 选区清空立即关闭；键盘扩选等非拖选的变化合并到下一帧评估。
      if (document.getSelection()?.isCollapsed ?? true) close();
      else schedule();
    };
    const scroller = scrollContainerRef.current;
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("pointerup", handlePointerUp, true);
    document.addEventListener("selectionchange", handleSelectionChange);
    scroller?.addEventListener("scroll", close, { passive: true });
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("pointerup", handlePointerUp, true);
      document.removeEventListener("selectionchange", handleSelectionChange);
      scroller?.removeEventListener("scroll", close);
    };
  }, [canAnnotate, scrollContainerRef, textQuote]);

  if (!state) return null;
  return (
    <Popover open onOpenChange={(open) => { if (!open) setState(null); }}>
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent
        ref={menuRef}
        role="menu"
        aria-label="回复选区操作"
        side="bottom"
        align="start"
        sideOffset={MENU_GAP_PX}
        collisionPadding={VIEWPORT_MARGIN_PX}
        // 选区可能部分滚出视口，菜单仍要完整留在视口内，不跟着锚点出界。
        sticky="always"
        className="min-w-40 p-1 animate-[annotation-pop-in_120ms_ease-out_both] motion-reduce:animate-none"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <Button
          className="w-full justify-start"
          variant="ghost"
          size="sm"
          role="menuitem"
          // 按下时不让按钮抢走焦点，否则原生选区会先被清掉。
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const { action } = state;
            if (action.kind === "annotation") {
              if (canAnnotate(action.draft.assistantMessageId)) onAddAnnotation(action.draft);
            } else if (textQuote?.canQuote(action.messageId)) {
              textQuote.append(action.text);
            }
            document.getSelection()?.removeAllRanges();
            setState(null);
          }}
        >
          <MessageSquarePlus size={15} aria-hidden="true" />
          {state.action.kind === "annotation" ? "添加到对话" : "引用为文本"}
        </Button>
      </PopoverContent>
    </Popover>
  );
}
