import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { MessageBlock } from "@actspace/shared";
import { ApprovalCard, ApprovalActions, useApprovalDecision } from "../components/messages/ApprovalParts";
import { renderMessage } from "../components/conversation/render-message";
import { useRunTarget } from "../target/use-run-target";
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
    expect(screen.getByText("ubuntu-dev")).toBeInTheDocument();
  });

  it("看着它执行完：标签淡出，整行悬停提示「在 ubuntu-dev 上执行」", async () => {
    const view = await mount(remoteTool("running"));
    view.rerender(<>{renderMessage(remoteTool("completed"))}</>);
    expect(tagState()).toBe("faded");
    expect(document.querySelector("[data-remote-tool]")).toHaveAttribute("title", "在 ubuntu-dev 上执行");
  });

  it("失败的行保留标签", async () => {
    const view = await mount(remoteTool("running"));
    view.rerender(<>{renderMessage(remoteTool("failed", { isError: true }))}</>);
    expect(tagState()).toBe("shown");
  });

  it("重新打开历史会话：成功的行没有标签只有提示，失败的行带标签", async () => {
    const done = await mount(remoteTool("completed"));
    expect(tagState()).toBeNull();
    expect(document.querySelector("[data-remote-tool]")).toHaveAttribute("title", "在 ubuntu-dev 上执行");
    done.unmount();
    await mount(remoteTool("failed", { isError: true }));
    expect(tagState()).toBe("shown");
  });

  it("被拒绝的行不带标签；本机工具名里的 `__` 认不出服务器时不加", async () => {
    await mount(remoteTool("denied"));
    expect(tagState()).toBeNull();
    cleanup();
    setupBridge({}, "hands");
    render(<>{renderMessage(remoteTool("running", { toolName: "local__thing" }))}</>);
    await act(async () => { await Promise.resolve(); });
    expect(document.querySelector("[data-remote-tool]")).toBeNull();
  });

  it("工具行换成别的块种类（实时通用行变成持久化 bash 行）时淡出状态不丢", async () => {
    const view = await mount(remoteTool("running"));
    const bash = { kind: "bash", id: "turn:run:tool:call-1", renderKey: "turn:run:tool:call-1", createdAt: "t", command: "tail", title: "tail", status: "completed", origin: { serverId: "ubuntu-dev", serverName: "ubuntu-dev", tool: "bash" } } as unknown as MessageBlock;
    view.rerender(<>{renderMessage(bash)}</>);
    expect(tagState()).toBe("faded");
  });
});

describe("审批卡的服务器标签", () => {
  function Card({ requestId }: { requestId: string }) {
    const decision = useApprovalDecision(requestId);
    return <ApprovalCard verb="允许执行" target="tail nginx log" serverName={decision.serverName} actions={<ApprovalActions state={decision} primaryLabel="允许" />} />;
  }
  const renderCard = (requestId: string) => render(<RunTargetContext.Provider value={legacyRunTarget({ kind: "local" } as never)}><Card requestId={requestId} /></RunTargetContext.Provider>);

  it("远端调用的审批卡在标题行显示服务器名", async () => {
    setupBridge({}, "hands");
    renderCard("mock-hand-approval-1");
    expect(await screen.findByText("ubuntu-dev")).toBeInTheDocument();
    expect(document.querySelector("[data-server-tag]")).not.toBeNull();
  });

  it("本机审批没有标签", async () => {
    setupBridge({}, "approval-pending");
    renderCard("mock-approval-1");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(document.querySelector("[data-server-tag]")).toBeNull();
    expect(within(screen.getByLabelText("等待确认")).getByText("tail nginx log")).toBeInTheDocument();
  });
});

describe("运行位置菜单只列完整 Agent", () => {
  it("useRunTarget 的 choices.hosts 去掉手", async () => {
    setupBridge({}, "hands");
    const { result } = renderHook(() => useRunTarget({ sessionId: null, locked: false, local: {} }));
    await waitFor(() => expect(result.current.choices.hosts.map((host) => host.hostId)).toEqual(["devbox", "gpu-server"]));
  });
});
