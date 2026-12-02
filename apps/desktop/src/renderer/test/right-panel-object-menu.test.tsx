import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { RightPanel } from "../components/RightPanel";
import { RightPanelObjectMenu } from "../components/right-panel/RightPanelObjectMenu";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { TooltipProvider } from "../components/ui/Tooltip";

function renderMenu(sessionId: string | null, agentPanelsEnabled = false) {
  render(
    <TooltipProvider>
      <RightPanelProvider initialOpen>
        <RightPanel />
        <RightPanelObjectMenu sessionId={sessionId} agentPanelsEnabled={agentPanelsEnabled} />
      </RightPanelProvider>
    </TooltipProvider>,
  );
  return screen.getByRole("button", { name: "新建右侧面板对象" });
}

describe("RightPanelObjectMenu", () => {
  it("opens a tab from the keyboard", async () => {
    const user = userEvent.setup();
    const trigger = renderMenu(null);
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("menuitem", { name: "MD 文档" })).toHaveFocus();
    expect(screen.queryByRole("menuitem", { name: "终端" })).not.toBeInTheDocument();

    await user.keyboard("{End}{Enter}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "上下文" })).toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("offers 子 Agent and 后台任务 when the run target has agent panels (a remote Agent session), and opens them for the session", async () => {
    const user = userEvent.setup();
    const trigger = renderMenu("remote-s", true);
    await user.click(trigger);
    expect(screen.getByRole("menuitem", { name: "子 Agent" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "后台任务" }));
    expect(await screen.findByRole("tab", { name: "后台任务" })).toBeInTheDocument();
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "子 Agent" }));
    expect(await screen.findByRole("tab", { name: "子 Agent" })).toBeInTheDocument();
  });

  it("leaves the two out when the target has no agent panels, and disables them without a session", async () => {
    const user = userEvent.setup();
    await user.click(renderMenu("s"));
    expect(screen.queryByRole("menuitem", { name: "后台任务" })).not.toBeInTheDocument();
  });

  it("disables them without a session", async () => {
    const user = userEvent.setup();
    await user.click(renderMenu(null, true));
    expect(screen.getByRole("menuitem", { name: "后台任务" })).toHaveAttribute("aria-disabled", "true");
  });
});
