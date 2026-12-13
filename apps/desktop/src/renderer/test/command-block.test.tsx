import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { CommandBlock } from "../components/settings/hosts/CommandBlock";

afterEach(() => cleanup());

describe("CommandBlock", () => {
  it("深色底上把 text / text-muted / hover-overlay 都改写成终端色，ghost 复制按钮悬停时字不会变成亮色主题的深色", () => {
    const { container } = render(<CommandBlock command="pnpm deploy:dev:agent EV" />);
    const block = container.firstElementChild!;
    expect(block.className).toContain("bg-terminal-bg");
    expect(block.className).toContain("[--act-color-text:var(--act-color-terminal-text)]");
    expect(block.className).toContain("[--act-color-text-muted:var(--act-color-terminal-text)]");
    expect(block.className).toContain("[--act-color-hover-overlay:var(--act-color-terminal-border)]");
    const button = screen.getByRole("button", { name: "复制命令" });
    expect(button.className).toContain("enabled:hover:text-text-main");
    expect(block.contains(button)).toBe(true);
  });
});
