import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { clipTooltipText, TOOL_LOG_TOOLTIP_MAX_CHARS, ToolLogLine } from "../components/messages/ToolLogLine";

afterEach(() => {
  cleanup();
  delete (HTMLElement.prototype as unknown as { scrollWidth?: number }).scrollWidth;
  delete (HTMLElement.prototype as unknown as { clientWidth?: number }).clientWidth;
});

describe("tool row hover tooltip", () => {
  it("clips long text and limits the line count", () => {
    expect(clipTooltipText("短")).toBe("短");
    const clipped = clipTooltipText("字".repeat(5000));
    expect(clipped).toHaveLength(TOOL_LOG_TOOLTIP_MAX_CHARS);
    expect(clipped.endsWith("…")).toBe(true);

    Object.defineProperty(HTMLElement.prototype, "scrollWidth", { configurable: true, value: 600 });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 300 });
    render(<ToolLogLine message={{ kind: "tool", id: "t1", toolName: "x", title: "x", content: "字".repeat(5000), status: "completed", createdAt: "2026-12-13T00:00:00.000Z" } as never} />);
    const row = document.querySelector(".has-overflow-text")!;
    act(() => { fireEvent.mouseEnter(row); });
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip.textContent!.length).toBeLessThanOrEqual(TOOL_LOG_TOOLTIP_MAX_CHARS);
    expect(tooltip.querySelector(".line-clamp-6")).not.toBeNull();
  });
});
