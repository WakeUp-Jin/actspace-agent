import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { MessageBlock } from "@actspace/shared";
import { ToolLogLine } from "../components/messages/ToolLogLine";

const diagnostic = "The requested filesystem resource does not exist.";
const base = { id: "missing", createdAt: "now", displayText: diagnostic };

describe("failed filesystem tool results", () => {
  it.each(["failed", "denied", "aborted", "outcome-unknown"] as const)("keeps read identity and expandable diagnostics for %s", async (status) => {
    const onOpenFile = vi.fn();
    const onExpand = vi.fn();
    render(<ToolLogLine message={{ ...base, kind: "read", filePath: "missing.txt", status }} onOpenFile={onOpenFile} onExpand={onExpand} />);
    const toggle = screen.getByRole("button", { name: /读取.*missing.txt/ });
    expect(toggle).toHaveTextContent({ failed: "读取失败", denied: "已拒绝", aborted: "已停止", "outcome-unknown": "结果未知" }[status]);
    expect(toggle.closest("article")).toHaveClass("is-error");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    expect(screen.getByText(diagnostic)).toBeVisible();
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(onExpand).toHaveBeenCalledOnce();
    await userEvent.click(toggle);
    expect(screen.queryByText(diagnostic)).not.toBeInTheDocument();
  });

  const siblings: MessageBlock[] = [
    { ...base, kind: "directory_list", path: "missing-dir", status: "failed" },
    { ...base, kind: "grep", pattern: "needle", scope: "missing-dir", status: "failed" },
    { ...base, kind: "glob", pattern: "*.md", scope: "missing-dir", status: "failed" },
    { ...base, kind: "search", query: "needle", scope: "missing-dir", status: "failed" },
  ];
  it.each(siblings)("preserves target and local failure details for $kind without a lazy loader", async (message) => {
    render(<ToolLogLine message={message as Parameters<typeof ToolLogLine>[0]["message"]} />);
    const toggle = screen.getByRole("button", { name: /失败.*missing-dir/ });
    await userEvent.click(toggle);
    expect(within(toggle.closest("article")!).getByText(diagnostic)).toBeVisible();
  });

  it.each([
    ["failed", "DeepSeek 在 180 秒内没有完成解析。"],
    ["denied", "文档解析已关闭或 DeepSeek 未连接。"],
  ] as const)("shows a %s read_document row's error text, not its stale preview", async (status, errorText) => {
    render(<ToolLogLine message={{ ...base, kind: "read", filePath: "", displayText: "报告.pdf", status, resultPreview: ["stale"], document: { name: "报告.pdf", errorText } }} />);
    const toggle = screen.getByRole("button", { name: new RegExp(`读取 报告.pdf ${status === "failed" ? "失败" : "已拒绝"}`) });
    await userEvent.click(toggle);
    expect(within(toggle.closest("article")!).getByText(errorText)).toBeVisible();
    expect(screen.queryByText("stale")).not.toBeInTheDocument();
  });

  it("does not expose stale success previews on a failed read", async () => {
    render(<ToolLogLine message={{ ...base, kind: "read", filePath: "missing.txt", status: "failed", resultPreview: ["STALE_SUCCESS"] }} />);
    await userEvent.click(screen.getByRole("button", { name: /读取失败.*missing.txt/ }));
    expect(screen.getByText(diagnostic)).toBeVisible();
    expect(screen.queryByText("STALE_SUCCESS")).not.toBeInTheDocument();
  });

  it("shows an explicit zero for an empty completed directory and its result", async () => {
    render(<ToolLogLine message={{ ...base, kind: "directory_list", path: "empty", status: "completed", entryCount: 0, resultPreview: ["(empty directory)"] }} />);
    await userEvent.click(screen.getByRole("button", { name: "列出 empty 0 项" }));
    expect(screen.getByText("(empty directory)")).toBeVisible();
    expect(document.querySelector(".is-error")).toBeNull();
  });
});
