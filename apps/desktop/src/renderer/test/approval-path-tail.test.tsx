import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { MessageBlock } from "@actspace/shared";
import { ApprovalTailText } from "../components/messages/ApprovalParts";
import { renderMessage } from "../components/conversation/render-message";
import { TooltipProvider } from "../components/ui/Tooltip";
import { setupBridge } from "./helpers/bridge";

afterEach(() => cleanup());

const LONG = "/tmp/team-documents/weekly-review/archive/2026/wa5-X2";
const mount = async (message: MessageBlock) => {
  setupBridge({}, "approval-pending");
  const view = render(<TooltipProvider>{renderMessage(message)}</TooltipProvider>);
  await act(async () => {});
  return view;
};

describe("审批卡的路径目标保留末段，完整路径放 title", () => {
  it("ApprovalTailText：目录在前先收缩，末段单独一段不收缩；没有分隔符时整段可见，title 都是原文", () => {
    const { container, rerender } = render(<ApprovalTailText text={LONG} />);
    const root = container.querySelector("[data-approval-tail]")!;
    expect(root).toHaveAttribute("title", LONG);
    expect(root.children).toHaveLength(2);
    expect(root.children[0]).toHaveClass("truncate");
    expect(root.children[1]).toHaveClass("shrink-0");
    expect(root.children[1]).toHaveTextContent("wa5-X2");
    rerender(<ApprovalTailText text="plain-name" />);
    expect(container.querySelector("[data-approval-tail]")).toHaveAttribute("title", "plain-name");
    expect(container.querySelector("[data-approval-tail]")?.children).toHaveLength(1);
  });

  it("脱敏后的文字原样显示，不还原", () => {
    const { container } = render(<ApprovalTailText text="/srv/app/G4-[REDACTED].txt" />);
    expect(container.querySelector("[data-approval-tail]")).toHaveAttribute("title", "/srv/app/G4-[REDACTED].txt");
    expect(screen.getByText("G4-[REDACTED].txt")).toBeInTheDocument();
  });

  it("通用审批卡：摘要和路径两处都保留末段，各有完整 title；借手来源标签仍在", async () => {
    await mount({
      kind: "tool", id: "t", renderKey: "t", createdAt: "t", toolName: "remote_hand", title: `列出 ${LONG}`, content: LONG,
      status: "pending", approvalRequestId: "r-generic",
    } as MessageBlock);
    const tails = document.querySelectorAll("[data-approval-tail]");
    expect(tails).toHaveLength(2);
    expect(tails[0]).toHaveAttribute("title", `列出 ${LONG}`);
    expect(tails[1]).toHaveAttribute("title", LONG);
    for (const tail of Array.from(tails)) expect(tail.lastElementChild).toHaveTextContent("wa5-X2");
  });

  it("Bash 审批卡的工作目录保留末段，title 是完整路径", async () => {
    await mount({ kind: "bash", id: "b", createdAt: "t", title: "Bash", status: "pending", command: "ls", cwd: LONG, approvalRequestId: "r-bash", sandboxed: false } as MessageBlock);
    const tail = document.querySelector(".approval-card-footer [data-approval-tail]")!;
    expect(tail).toHaveAttribute("title", LONG);
    expect(tail.lastElementChild).toHaveTextContent("wa5-X2");
  });

  it("读取 / 删除审批卡的路径目标：末段独立保留，完整路径 title", async () => {
    await mount({ kind: "read", id: "r", createdAt: "t", filePath: LONG, displayText: "", status: "pending", approvalRequestId: "r-read" } as unknown as MessageBlock);
    expect(document.querySelector(".approval-path")).toHaveAttribute("title", LONG);
    expect(document.querySelector(".approval-path")?.lastElementChild).toHaveTextContent("wa5-X2");
    cleanup();
    await mount({ kind: "delete", id: "d", createdAt: "t", filePath: LONG, displayText: "", status: "pending", approvalRequestId: "r-del" } as unknown as MessageBlock);
    expect(document.querySelector(".approval-path")).toHaveAttribute("title", LONG);
  });
});

describe("删除行内文字只写文件名，完整路径放 title", () => {
  it("已作答的删除行：Delete 文件名；块里 filePath 是完整路径", async () => {
    const { findByText } = await mount({ kind: "delete", id: "d2", createdAt: "t", filePath: "/tmp/workspace/notes.md", displayText: "", status: "pending", approvalRequestId: "mock-approval-1" } as unknown as MessageBlock);
    const { default: userEvent } = await import("@testing-library/user-event");
    await userEvent.setup().click(screen.getByRole("button", { name: "删除" }));
    const line = await findByText("Delete notes.md");
    expect(line).toHaveAttribute("title", "/tmp/workspace/notes.md");
  });
});
