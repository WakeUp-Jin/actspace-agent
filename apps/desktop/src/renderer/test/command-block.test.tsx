import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CommandBlock } from "../components/settings/hosts/CommandBlock";

afterEach(() => cleanup());

describe("CommandBlock", () => {
  it("底色跟随主题：用 surface-subtle，不再改写成终端色，复制按钮和别处的 ghost 按钮同色", () => {
    const { container } = render(<CommandBlock command="pnpm deploy:dev:agent EV" />);
    const block = container.firstElementChild!;
    expect(block.className).toContain("bg-surface-subtle");
    expect(block.className).not.toContain("terminal");
    const button = screen.getByRole("button", { name: "复制命令" });
    expect(block.contains(button)).toBe(true);
    expect(button.className).toContain("enabled:hover:text-text-main");
  });

  it("复制的是命令本身，不带行首的 $；复制后按钮写「已复制」", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<CommandBlock command="actspace-agent pair" />);
    expect(screen.getByText("actspace-agent pair").textContent).toBe("actspace-agent pair");
    await user.click(screen.getByRole("button", { name: "复制命令" }));
    expect(writeText).toHaveBeenCalledWith("actspace-agent pair");
    expect(await screen.findByText("已复制")).toBeInTheDocument();
  });
});
