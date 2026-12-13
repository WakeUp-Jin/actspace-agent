import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import type { MessageBlock } from "@actspace/shared";
import { ApprovalCard, ApprovalActions, useApprovalDecision } from "../components/messages/ApprovalParts";
import { renderMessage } from "../components/conversation/render-message";
import { RunTargetContext } from "../target/run-target-context";
import { legacyRunTarget } from "./helpers/workbench";
import { setupBridge } from "./helpers/bridge";

afterEach(() => cleanup());

type Status = "running" | "completed" | "failed" | "denied";
function remoteTool(status: Status, overrides: Partial<Extract<MessageBlock, { kind: "tool" }>> = {}): MessageBlock {
  return { kind: "tool", id: "turn:run:tool:call-1", renderKey: "turn:run:tool:call-1", createdAt: "t", toolName: "ubuntu_dev__bash", title: "tail nginx log", content: "", status, ...overrides } as MessageBlock;
}
const tagState = () => document.querySelector("[data-server-tag]")?.getAttribute("data-server-tag") ?? null;

async function mount(message: MessageBlock) {
  setupBridge({}, "hands");
  const view = render(<>{renderMessage(message)}</>);
  // 手视图异步读到之后才认得出代理前缀对应哪台服务器。
  await waitFor(() => expect(document.querySelector("[data-remote-tool]")).not.toBeNull());
  return view;
}

describe("远端工具行的服务器标签", () => {
  it("执行中显示服务器名", async () => {
    await mount(remoteTool("running"));
    expect(tagState()).toBe("shown");
    expect(screen.getByText("ubuntu-dev · bash")).toBeInTheDocument();
  });

  it("看着它执行完：标签留着，写「服务名 · 实际工具」", async () => {
    const view = await mount(remoteTool("running"));
    view.rerender(<>{renderMessage(remoteTool("completed"))}</>);
    expect(tagState()).toBe("shown");
    expect(screen.getByText("ubuntu-dev · bash")).toBeInTheDocument();
  });

  it("失败的行保留标签", async () => {
    const view = await mount(remoteTool("running"));
    view.rerender(<>{renderMessage(remoteTool("failed", { isError: true }))}</>);
    expect(tagState()).toBe("shown");
  });

  it("重新打开历史会话：成功和失败的行都带标签，非 Bash 借手写出实际工具", async () => {
    const done = await mount(remoteTool("completed"));
    expect(tagState()).toBe("shown");
    expect(screen.getByText("ubuntu-dev · bash")).toBeInTheDocument();
    done.unmount();
    await mount(remoteTool("failed", { isError: true }));
    expect(tagState()).toBe("shown");
    cleanup();
    const read = { kind: "read", id: "turn:run:tool:call-2", renderKey: "turn:run:tool:call-2", createdAt: "t", filePath: "/etc/hosts", displayText: "Read /etc/hosts", status: "completed", origin: { serverId: "ubuntu-dev", serverName: "ubuntu-dev", tool: "read_file" } } as unknown as MessageBlock;
    await mount(read);
    expect(screen.getByText("ubuntu-dev · read_file")).toBeInTheDocument();
  });

  it("Bash 行的标题已经带「服务名 · 实际工具」：完成、执行中、失败、拒绝、取消都不再叠第二个标签", async () => {
    const origin = { serverId: "ubuntu-dev", serverName: "ubuntu-dev", tool: "bash" };
    const bash = (status: string, extra: Record<string, unknown> = {}) => ({ kind: "bash", id: "turn:run:tool:call-3", renderKey: "turn:run:tool:call-3", createdAt: "t", command: "", title: "ubuntu-dev · bash", commandPreview: "ubuntu-dev · bash", status, origin, ...extra }) as unknown as MessageBlock;
    setupBridge({}, "hands");
    const view = render(<>{renderMessage(bash("completed"))}</>);
    await waitFor(() => expect(document.querySelector("[data-remote-tool]")).not.toBeNull());
    expect(tagState()).toBeNull();
    expect(screen.getAllByText("ubuntu-dev · bash").length).toBeGreaterThan(0);
    // 执行中同样不叠第二个标签（恢复的审批批准后到结果之间）。
    view.rerender(<>{renderMessage(bash("running"))}</>);
    expect(tagState()).toBeNull();
    view.rerender(<>{renderMessage(bash("failed", { isError: true }))}</>);
    expect(tagState()).toBeNull();
    expect(screen.getAllByText(/ubuntu-dev · bash/).length).toBeGreaterThan(0);
    for (const status of ["denied", "cancelled", "aborted"]) {
      view.rerender(<>{renderMessage(bash(status))}</>);
      expect(tagState()).toBeNull();
    }
  });

  it("Bash 行可见文字里没有来源和工具时，失败、拒绝、取消仍标明来源；只有服务名没有实际工具也要补上工具", async () => {
    const origin = { serverId: "ubuntu-dev", serverName: "ubuntu-dev", tool: "bash" };
    const bash = (status: string, extra: Record<string, unknown> = {}) => ({ kind: "bash", id: "turn:run:tool:call-4", renderKey: "turn:run:tool:call-4", createdAt: "t", command: "", title: "Bash command", commandPreview: "Bash command", status, origin, ...extra }) as unknown as MessageBlock;
    setupBridge({}, "hands");
    const view = render(<>{renderMessage(bash("failed", { isError: true }))}</>);
    await waitFor(() => expect(document.querySelector("[data-remote-tool]")).not.toBeNull());
    expect(tagState()).toBe("shown");
    expect(screen.getByText("ubuntu-dev · bash")).toBeInTheDocument();
    for (const status of ["denied", "cancelled"]) {
      view.rerender(<>{renderMessage(bash(status))}</>);
      expect(tagState()).toBe("shown");
    }
    view.rerender(<>{renderMessage(bash("failed", { isError: true, title: "ubuntu-dev", commandPreview: "ubuntu-dev" }))}</>);
    expect(tagState()).toBe("shown");
  });

  it("非 Bash 的借手行被拒绝、取消也标明来源；本机工具名里的 `__` 认不出服务器时不加", async () => {
    await mount(remoteTool("denied"));
    expect(tagState()).toBe("shown");
    cleanup();
    setupBridge({}, "hands");
    render(<>{renderMessage(remoteTool("running", { toolName: "local__thing" }))}</>);
    await act(async () => { await Promise.resolve(); });
    expect(document.querySelector("[data-remote-tool]")).toBeNull();
  });

  it("工具行换成别的块种类（实时通用行变成持久化 bash 行）时标签不丢", async () => {
    const view = await mount(remoteTool("running"));
    const bash = { kind: "bash", id: "turn:run:tool:call-1", renderKey: "turn:run:tool:call-1", createdAt: "t", command: "tail", title: "tail", status: "completed", origin: { serverId: "ubuntu-dev", serverName: "ubuntu-dev", tool: "bash" } } as unknown as MessageBlock;
    view.rerender(<>{renderMessage(bash)}</>);
    expect(tagState()).toBe("shown");
  });
});

describe("审批卡的服务器标签", () => {
  function Card({ requestId }: { requestId: string }) {
    const decision = useApprovalDecision(requestId);
    return <ApprovalCard verb="允许执行" target="tail nginx log" serverName={decision.serverName} serverTool={decision.serverTool} actions={<ApprovalActions state={decision} primaryLabel="允许" />} />;
  }
  const renderCard = (requestId: string) => render(<RunTargetContext.Provider value={legacyRunTarget({ kind: "local" } as never)}><Card requestId={requestId} /></RunTargetContext.Provider>);

  it("远端调用的审批卡在标题行显示服务器名", async () => {
    setupBridge({}, "hands");
    renderCard("mock-hand-approval-1");
    // 服务名和实际工具一起写在标签里，标签自己的 title 也一样。
    const pill = await screen.findByText("ubuntu-dev · bash");
    expect(pill).toBeInTheDocument();
    expect(document.querySelector("[data-server-tag]")).toHaveAttribute("title", "ubuntu-dev · bash");
  });

  it("本机审批没有标签", async () => {
    setupBridge({}, "approval-pending");
    renderCard("mock-approval-1");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(document.querySelector("[data-server-tag]")).toBeNull();
    expect(within(screen.getByLabelText("等待确认")).getByText("tail nginx log")).toBeInTheDocument();
  });
});

describe("借手 Bash 实时行", () => {
  const live = (title: string, commandPreview: string) => ({ kind: "bash", id: "turn:run:tool:call-9", renderKey: "turn:run:tool:call-9", createdAt: "t", command: "sleep 9", title, commandPreview, status: "running" }) as unknown as MessageBlock;

  it("折叠行和悬浮文字写「服务名 · 实际工具 · 命令」", () => {
    render(<>{renderMessage(live("RiverLab · bash", "RiverLab · sleep 9; printf x"))}</>);
    const preview = screen.getByText("RiverLab · bash · sleep 9; printf x");
    expect(preview).toHaveAttribute("title", "RiverLab · bash · sleep 9; printf x");
  });

  it("完成后预览本身就是标题，原样显示；本机 Bash 不受影响", () => {
    const { unmount } = render(<>{renderMessage(live("RiverLab · bash", "RiverLab · bash"))}</>);
    expect(screen.getByText("RiverLab · bash")).toBeInTheDocument();
    unmount();
    render(<>{renderMessage(live("Bash command", "ls -la"))}</>);
    expect(screen.getByText("ls -la")).toHaveAttribute("title", "ls -la");
  });
});
