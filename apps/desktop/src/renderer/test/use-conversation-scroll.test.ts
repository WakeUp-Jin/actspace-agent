// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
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
  return { el, result, loadEarlier, scroll, update };
}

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
