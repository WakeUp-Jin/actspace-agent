import { act, render, screen } from "@testing-library/react";
import type { RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import { SessionRow } from "../SessionRow";

it("updates a quiet session's relative time without a Host event", () => {
  vi.useFakeTimers();
  const item = { updatedAt: new Date().toISOString() } as RuntimeSessionListItem;
  const row = { item, title: "闲置会话", status: "idle" as const, snippet: "Main" };
  const { unmount } = render(<SessionRow row={row} selected={false} onOpen={vi.fn()} />);
  try {
    expect(screen.getByText("刚刚")).toBeVisible();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText("1 分钟前")).toBeVisible();
  } finally {
    unmount();
    vi.useRealTimers();
  }
});
