import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { MessageBlock } from "@actspace/shared";
import { BashRunBlock } from "../components/messages/BashRunBlock";
import { PluginEditApprovalCard } from "../components/messages/PluginEditApproval";
import { TooltipProvider } from "../components/ui/Tooltip";

describe("approval reason fallback surfaces", () => {
  it("filters boilerplate in an expanded Bash result while keeping custom reasons and output", () => {
    const message: Extract<MessageBlock, { kind: "bash" }> = { kind: "bash", id: "b", createdAt: "now", title: "Bash", status: "failed", command: "ls", stdout: "output", reason: "Allow Bash to run this command once?\ncustom policy reason" };
    render(<TooltipProvider><BashRunBlock message={message} /></TooltipProvider>);
    expect(screen.getByText(/custom policy reason/)).toBeInTheDocument();
    expect(screen.queryByText(/Allow Bash/)).not.toBeInTheDocument();
  });
  it("filters a generic plugin approval purpose while review is unavailable", async () => {
    const message: Extract<MessageBlock, { kind: "tool" }> = { kind: "tool", id: "p", createdAt: "now", title: "修改插件", content: "", toolName: "plugin_edit_submit", status: "pending", approvalRequestId: "missing", approvalReason: "Allow Bash to run this command once?" };
    render(<TooltipProvider><PluginEditApprovalCard message={message} /></TooltipProvider>);
    await act(async () => {});
    expect(screen.queryByText(/Allow Bash/)).not.toBeInTheDocument();
  });
});
