import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ContextEntryList } from "../components/right-panel/context/ContextEntryList";
import type { CategoryEntry, ContextCategory } from "../components/right-panel/context/context-panel-model";
import { TooltipProvider } from "../components/ui/Tooltip";

const LONG_PATH = `/Users/someone/${"projects/".repeat(12)}app/CLAUDE.md`;
const entry = (path: string, preview: string): CategoryEntry => ({
  key: path, bucket: "rules", title: `…${path.slice(-30)}`, path, estimatedTokens: 40, source: "actspace.context-rules", preview, isNew: false, tokenDelta: 0,
});
const category: ContextCategory = {
  key: "rules", colorVar: "--act-context-rules", totalTokens: 80, removed: [], itemDelta: 0, tokenDelta: 0,
  entries: [entry("/home/me/.actspace/AGENTS.md", "Reply briefly."), entry("/repo/CLAUDE.md", "Run the tests."), entry(LONG_PATH, "Long path rule.")],
};

describe("rules in the context panel", () => {
  it("lists each rule file by its path and expands to the rule text", async () => {
    render(<TooltipProvider><ContextEntryList category={category} grandTotal={200} /></TooltipProvider>);
    expect(screen.getByText("AGENTS.md")).toBeInTheDocument();
    expect(document.querySelector('[title="/repo/CLAUDE.md"]')).not.toBeNull();
    // 名字由相邻元素拼成，中间有没有空格由布局决定，jsdom 里查不了，写 \s*。
    await userEvent.click(screen.getByRole("button", { name: /\/repo\/\s*CLAUDE\.md/ }));
    expect(screen.getByText("Run the tests.")).toBeInTheDocument();
    expect(screen.queryByText(/"content"/)).toBeNull();
  });

  it("keeps the file name visible for a long path and puts the full absolute path in the hover title", () => {
    render(<TooltipProvider><ContextEntryList category={category} grandTotal={200} /></TooltipProvider>);
    const row = document.querySelector(`[title="${LONG_PATH}"]`) as HTMLElement;
    expect(row).not.toBeNull();
    const parts = Array.from(row.children).map(child => child.textContent);
    expect(parts.at(-1)).toBe("CLAUDE.md");
    expect(parts.join("")).toBe(LONG_PATH);
    expect(row.textContent).not.toContain("…");
  });

  it("leaves other categories untouched: the title stays the visible text and the hover title", () => {
    const tool: CategoryEntry = { key: "read_file", bucket: "tools", title: "read_file", estimatedTokens: 10, isNew: false, tokenDelta: 0 };
    render(<TooltipProvider><ContextEntryList category={{ ...category, key: "tools", entries: [tool], totalTokens: 10 }} grandTotal={200} /></TooltipProvider>);
    expect(screen.getByText("read_file")).toHaveAttribute("title", "read_file");
  });
});
