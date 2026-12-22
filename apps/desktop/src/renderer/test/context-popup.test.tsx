import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ContextUsageSnapshot } from "@actspace/shared";
import { ContextPopup } from "../components/ContextPopup";
import { TooltipProvider } from "../components/ui/Tooltip";

/**
 * ContextPopup 测试覆盖：
 * 1. bucket 由 snapshot 配置驱动渲染（含未知 key 走兜底 label）；
 * 2. 不再渲染底部 footer（Total used / Compressed）；
 * 3. 点击 bucket 行做交叉高亮：选中行 aria-pressed=true，对应 meter 段也 pressed，再次点击可取消。
 */
function makeSnapshot(): ContextUsageSnapshot {
  return {
    totalTokens: 100,
    maxTokens: 200_000,
    percentUsed: 1,
    compressionCount: 3,
    cumulativeTokens: 100,
    buckets: [
      { key: "systemPrompt", name: "systemPrompt", label: "System prompt", tokens: 40, colorToken: "--act-context-system" },
      { key: "tools", name: "tools", label: "Tools", tokens: 60, colorToken: "--act-context-tools" },
    ],
  };
}

async function renderContextPopup(props: Omit<Parameters<typeof ContextPopup>[0], "anchorRef">) {
  const anchorRef = { current: document.body };
  const view = render(
    <TooltipProvider delayDuration={0}>
      <ContextPopup anchorRef={anchorRef} {...props} />
    </TooltipProvider>,
  );
  // 浮层一挂载就是打开的，位置由 Radix 异步算出；等它落地，用例结束时才没有更新在路上。
  await act(async () => {});
  return view;
}

describe("ContextPopup", () => {
  it("renders buckets from the snapshot and omits the footer", async () => {
    await renderContextPopup({ snapshot: makeSnapshot(), onClose: vi.fn() });

    expect(screen.getByText("系统提示词")).toBeInTheDocument();
    expect(screen.getByText("工具")).toBeInTheDocument();
    // 浮层挂在 body 上，不在 render 的 container 里。
    expect(document.querySelector(".context-meter")).toHaveClass("bg-[var(--act-color-meter-track)]");
    // 已移除的 footer 文案不应再出现。
    expect(screen.queryByText(/Total used/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Compressed/i)).not.toBeInTheDocument();
  });

  it("uses the shared registry fallback label for an unknown bucket key", async () => {
    const snapshot = makeSnapshot();
    // 故意塞一个注册表里没有的 key，模拟未来新增/未接线的 bucket（配置驱动兜底）。
    snapshot.buckets.push({
      key: "futureThing",
      name: "futureThing",
      label: "Future thing",
      tokens: 5,
      colorToken: "--act-context-fallback",
    } as unknown as (typeof snapshot.buckets)[number]);

    await renderContextPopup({ snapshot, onClose: vi.fn() });
    // 未知 key 经 getContextBucketDisplay 兜底，label 用 key 本身。
    expect(screen.getAllByText("futureThing").length).toBeGreaterThan(0);
  });

  it("shows <1% 已用 instead of 0% when there is data below one percent", async () => {
    const snapshot: ContextUsageSnapshot = {
      totalTokens: 2_190,
      maxTokens: 1_000_000,
      percentUsed: 0.219,
      compressionCount: 0,
      cumulativeTokens: 2_190,
      buckets: [
        { key: "tools", name: "tools", label: "Tools", tokens: 1_879, colorToken: "--act-context-tools" },
        { key: "conversation", name: "conversation", label: "Conversation", tokens: 311, colorToken: "--act-context-conversation" },
      ],
    };
    await renderContextPopup({ snapshot, onClose: vi.fn() });

    expect(screen.getByText("<1% 已用")).toBeInTheDocument();
    // meter 段宽相对 maxTokens：tools 占 ~0.19%，不再撑满整条。
    const toolsMeter = screen.getByRole("button", { name: "工具 ≈1.9K Token" });
    expect(toolsMeter.style.width).toBe(`${(1_879 / 1_000_000) * 100}%`);
  });

  it("keeps an unknown capacity distinct from zero usage", async () => {
    await renderContextPopup({ snapshot: { ...makeSnapshot(), maxTokens: 0, percentUsed: 0 }, onClose: vi.fn() });

    expect(screen.getByText("— 已用")).toBeInTheDocument();
    expect(screen.getByText(/\/ — Token/)).toBeInTheDocument();
    expect(screen.queryByText(/Unknown/)).not.toBeInTheDocument();
  });

  it("shows an expand button only when onExpand is provided and invokes it", async () => {
    const user = userEvent.setup();
    const onExpand = vi.fn();
    const { rerender } = await renderContextPopup({ snapshot: makeSnapshot(), onClose: vi.fn() });
    expect(screen.queryByLabelText("查看完整上下文")).not.toBeInTheDocument();

    rerender(
      <TooltipProvider delayDuration={0}>
        <ContextPopup anchorRef={{ current: document.body }} snapshot={makeSnapshot()} onClose={vi.fn()} onExpand={onExpand} />
      </TooltipProvider>,
    );
    await user.click(screen.getByLabelText("查看完整上下文"));
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  it("shows a readable tooltip for the close button", async () => {
    const user = userEvent.setup();
    await renderContextPopup({ snapshot: makeSnapshot(), onClose: vi.fn() });

    await user.hover(screen.getByRole("button", { name: "关闭上下文" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("关闭上下文用量");
  });

  it("cross-highlights the matching meter segment when a bucket row is toggled", async () => {
    const user = userEvent.setup();
    await renderContextPopup({ snapshot: makeSnapshot(), onClose: vi.fn() });

    // 分类行：≈token 加占已用的比例（60 / 100）。
    // 名字由相邻元素拼成，中间有没有空格由布局决定，jsdom 里查不了，写 \s*。
    const toolsRow = screen.getByRole("button", { name: /^工具\s*≈60\s*60%$/ });
    const toolsMeter = screen.getByRole("button", { name: "工具 ≈60 Token" });

    expect(toolsRow).toHaveAttribute("aria-pressed", "false");
    expect(toolsMeter).toHaveAttribute("aria-pressed", "false");

    await user.click(toolsRow);
    expect(toolsRow).toHaveAttribute("aria-pressed", "true");
    expect(toolsMeter).toHaveAttribute("aria-pressed", "true");

    // 再次点击取消选中（无默认选中态）。
    await user.click(toolsRow);
    expect(toolsRow).toHaveAttribute("aria-pressed", "false");
    expect(toolsMeter).toHaveAttribute("aria-pressed", "false");
  });
});
