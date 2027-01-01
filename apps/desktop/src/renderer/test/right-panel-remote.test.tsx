import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { RightPanel } from "../components/RightPanel";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { TooltipProvider } from "../components/ui/Tooltip";

// 远端会话：子 Agent、后台任务、上下文可用；文档和改动依赖本机路径，不出现。
function renderPanel(props: { developmentEnabled: boolean; agentPanelsEnabled: boolean }, tabs: Parameters<typeof RightPanelProvider>[0]["initialTabs"] = []) {
  return render(<TooltipProvider><RightPanelProvider initialOpen initialTabs={tabs}><RightPanel sessionId="host:devbox:s" {...props} /></RightPanelProvider></TooltipProvider>);
}

describe("RightPanel on a remote session", () => {
  it("skips another session's hidden side chat when closing the active preview", async () => {
    const user = userEvent.setup();
    renderPanel({ developmentEnabled: false, agentPanelsEnabled: true }, [
      { id: "a", kind: "image", title: "a.png", src: "data:image/png;base64,AA==" },
      { id: "side-chat:s", kind: "sideChat", title: "其他会话的侧聊", parentSessionId: "local", sessionId: "s" },
      { id: "b", kind: "image", title: "b.png", src: "data:image/png;base64,AA==" },
    ]);
    expect(screen.queryByRole("tab", { name: "其他会话的侧聊" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "关闭 a.png" }));
    expect(screen.getByRole("tab", { name: "b.png", selected: true })).toBeInTheDocument();
  });

  it("offers the three agent panels and hides the ones that need local paths", () => {
    renderPanel({ developmentEnabled: false, agentPanelsEnabled: true });
    for (const name of ["子 Agent", "后台任务", "上下文"]) expect(screen.getByRole("button", { name })).toBeEnabled();
    for (const name of ["MD 文档", "改动"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("offers neither agent panel nor docs when the target supports none of them", () => {
    renderPanel({ developmentEnabled: false, agentPanelsEnabled: false });
    expect(screen.queryByRole("button", { name: "子 Agent" })).toBeNull();
    expect(screen.queryByRole("button", { name: "后台任务" })).toBeNull();
    expect(screen.getByRole("button", { name: "上下文" })).toBeEnabled();
  });

  it("keeps a restored subagents tab out of the strip when the panels are off, and shows it when on", () => {
    const tabs = [{ id: "subagents", kind: "subagents", title: "子 Agent", sessionId: "host:devbox:s" }] as never;
    const off = renderPanel({ developmentEnabled: true, agentPanelsEnabled: false }, tabs);
    expect(screen.queryByRole("tab", { name: /子 Agent/ })).toBeNull();
    off.unmount();
    renderPanel({ developmentEnabled: false, agentPanelsEnabled: true }, tabs);
    expect(screen.getByRole("tab", { name: /子 Agent/ })).toBeInTheDocument();
  });
});
