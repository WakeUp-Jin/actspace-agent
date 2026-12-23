// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useConversationScroll } from "../components/conversation/use-conversation-scroll";

function setup() {
  const loadEarlier = vi.fn(async () => {});
  const props: Parameters<typeof useConversationScroll>[0] = {
    sessionId: "s", messages: [], turns: [], isInitialComposer: false, messageScrollMounted: true,
    turnNavigationItems: [], sendScrollRequestId: 0, startTurnEdit: vi.fn(), turnEditActive: false,
    browse: {
      groups: [], listLoading: false, listError: null, retryList: vi.fn(), loadMore: vi.fn(),
      messageLoading: false, messageError: null, retryMessages: vi.fn(),
      hasEarlier: true, earlierLoading: false, earlierError: null, loadEarlier,
    },
  };
  const { result, rerender } = renderHook(useConversationScroll, { initialProps: props });
  const el = document.createElement("div");
  let height = 2000;
  Object.defineProperties(el, {
    scrollHeight: { get: () => height },
    clientHeight: { value: 500 },
  });
  result.current.scrollContainerRef.current = el;
  const scroll = (top: number) => {
    el.scrollTop = top;
    act(() => result.current.handleMessagesScroll());
  };
  scroll(1500);
  const update = (nextHeight: number, earlierLoading = false) => {
    height = nextHeight;
    rerender({ ...props, messages: [], browse: { ...props.browse!, earlierLoading } });
  };
  /** The content changes height in a commit that does not reach the hook (a reply re-rendering on its own). */
  const resize = (nextHeight: number) => { height = nextHeight; };
  /** The scroll container is in place: the hook starts observing it, as it does once the messages are mounted. */
  const observe = () => {
    rerender({ ...props, messageScrollMounted: false });
    rerender(props);
  };
  return { el, result, loadEarlier, scroll, update, resize, observe };
}

/** Stands in for the browser's ResizeObserver: `deliver` is the delivery that follows layout in a frame. */
function stubResizeObserver() {
  const callbacks = new Set<() => void>();
  vi.stubGlobal("ResizeObserver", class {
    private readonly run: () => void;
    constructor(callback: ResizeObserverCallback) { this.run = () => callback([], this as unknown as ResizeObserver); }
    observe() { callbacks.add(this.run); }
    unobserve() {}
    disconnect() { callbacks.delete(this.run); }
  });
  return { deliver: () => act(() => { for (const run of callbacks) run(); }) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("leaves the reading position alone during output and resumes following at the bottom", () => {
  const { el, result, scroll, update } = setup();
  scroll(800);
  update(2200);
  expect(el.scrollTop).toBe(800);
  expect(result.current.overflowAnchor).toBe("auto");
  scroll(1700);
  update(2400);
  expect(result.current.overflowAnchor).toBe("none");
  expect(el.scrollTop).toBe(2400); // jsdom does not clamp scrollTop.
});

// A block of the streaming reply renders shorter than its placeholder (a `$$` formula, 25px in the measured case). The
// browser pulls scrollTop back to the new bottom and queues the scroll event for the next frame; by the time it is
// handled the reply has grown again, so "scrollTop went down and we are not at the bottom" looks like the reader
// scrolling up. Numbers below are the measured ones, shifted: bottom at 1500 of 2000, 25px shorter, then 74px longer.
it("keeps following when a block renders shorter and the reply grows before the queued scroll event", () => {
  const { el, result, update, resize } = setup();
  el.scrollTop = 1475;
  update(1975);
  resize(2049);
  act(() => result.current.handleMessagesScroll());
  update(2100);
  expect(el.scrollTop).toBe(2100);
  expect(result.current.overflowAnchor).toBe("none");
});

it("keeps following when only the ResizeObserver sees the shorter block", () => {
  const { deliver } = stubResizeObserver();
  const { el, result, resize, observe } = setup();
  observe();
  el.scrollTop = 1475;
  resize(1975);
  deliver();
  resize(2049);
  act(() => result.current.handleMessagesScroll());
  deliver();
  expect(el.scrollTop).toBe(2049);
  expect(result.current.overflowAnchor).toBe("none");
});

it("still stops following when the reader moves up from a position the follow logic has seen", () => {
  const { deliver } = stubResizeObserver();
  const { el, result, scroll, resize, observe } = setup();
  observe();
  el.scrollTop = 1475;
  resize(1975);
  deliver();
  // Dragging the scrollbar or pressing Page Up: no wheel event, only the scroll event.
  scroll(1300);
  resize(2049);
  deliver();
  expect(el.scrollTop).toBe(1300);
  expect(result.current.overflowAnchor).toBe("auto");
});

it("uses the explicit history offset once while prepending, then restores native anchoring", () => {
  const { el, result, loadEarlier, scroll, update } = setup();
  scroll(180);
  expect(loadEarlier).toHaveBeenCalledTimes(1);
  update(2030, true);
  expect(result.current.overflowAnchor).toBe("none");
  update(2900);
  expect(el.scrollTop).toBe(1080);
  expect(result.current.overflowAnchor).toBe("auto");
  update(3000);
  expect(el.scrollTop).toBe(1080);
});
