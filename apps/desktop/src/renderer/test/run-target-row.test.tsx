import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { TooltipProvider } from "../components/ui/Tooltip";
import { RunTargetRow, type RunTargetField, type RunTargetRowProps } from "../components/composer/RunTargetRow";
import { describeReadiness } from "../target/readiness";
import { capabilitiesOf, type RunTarget } from "../target/run-target";

const LOCAL: RunTarget = { kind: "local", branch: "main" };
const REMOTE: RunTarget = { kind: "remote", hostId: "dev", hostName: "dev-box", workspaceId: "api", workspaceName: "api-server" };
const DESCRIPTION = { state: "ready", workspaces: [{ id: "api", name: "api-server", path: "/srv/api" }, { id: "web", name: "web", path: "/srv/web" }], models: [], defaultModel: "" };

function renderRow(overrides: Partial<Omit<RunTargetRowProps, "openField" | "onOpenChange" | "local">> & { local?: Partial<RunTargetRowProps["local"]> } = {}) {
  const calls = {
    onSelectRemoteWorkspace: vi.fn(),
    onSelectWorkspace: vi.fn(), onUseExistingWorkspace: vi.fn(), onCreateWorkspaceFolder: vi.fn(), onSelectBranch: vi.fn(), onSelectRunLocation: vi.fn(),
  };
  const target = overrides.target ?? LOCAL;
  function Harness() {
    const [openField, setOpenField] = useState<RunTargetField | null>(null);
    return (
      <RunTargetRow
        openField={openField}
        onOpenChange={(field, open) => setOpenField((current) => (open ? field : current === field ? null : current))}
        target={target}
        notReady={overrides.notReady ?? null}
        locationOnly={overrides.locationOnly}
        remoteDescription={overrides.remoteDescription}
        onSelectRemoteWorkspace={calls.onSelectRemoteWorkspace}
        local={{
          workspaces: [{ value: "/work/actspace", label: "actspace" }, { value: "/work/wiki", label: "wiki" }],
          selectedWorkspaceRoot: "/work/actspace",
          workspaceLabel: "actspace",
          branchLabel: "main",
          branches: [{ name: "main" }, { name: "dev" }],
          selectedBranch: "main",
          runLocation: "this_mac",
          newWorktree: capabilitiesOf(target, { gitStatus: "ready" }).newWorktree,
          onSelectWorkspace: calls.onSelectWorkspace,
          onUseExistingWorkspace: calls.onUseExistingWorkspace,
          onCreateWorkspaceFolder: calls.onCreateWorkspaceFolder,
          onSelectBranch: calls.onSelectBranch,
          onSelectRunLocation: calls.onSelectRunLocation,
          ...overrides.local,
        }}
      />
    );
  }
  render(<TooltipProvider><Harness /></TooltipProvider>);
  return calls;
}

afterEach(() => cleanup());

describe("RunTargetRow", () => {
  it("shows three text buttons on the local machine and selects a branch", async () => {
    const user = userEvent.setup();
    const calls = renderRow();
    const row = screen.getByLabelText("初始工作区与运行位置选择");
    expect(within(row).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["选择工作区", "选择分支", "选择运行位置"]);
    for (const button of within(row).getAllByRole("button")) {
      expect(button).toHaveClass("h-7", "text-act-sm", "text-text-muted", "hover:text-text-main", "hover:bg-hover-overlay", "rounded-act-sm");
      expect(button).toHaveAttribute("aria-haspopup", "menu");
    }
    expect(screen.getByRole("button", { name: "选择运行位置" })).toHaveTextContent("本机");

    await user.click(screen.getByRole("button", { name: "选择分支" }));
    await user.click(screen.getByRole("menuitemradio", { name: "dev" }));
    expect(calls.onSelectBranch).toHaveBeenCalledWith("dev");
  });

  it("shows the full path of a recent workspace on hover and on keyboard focus", async () => {
    const user = userEvent.setup();
    renderRow();
    await user.click(screen.getByRole("button", { name: "选择工作区" }));
    await user.hover(screen.getByRole("menuitemradio", { name: /^wiki/ }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("/work/wiki");
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("menuitemradio", { name: /^actspace/ })).toHaveFocus();
    await waitFor(() => expect(screen.getByRole("tooltip")).toHaveTextContent("/work/actspace"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("creates a workspace folder inside the menu without the menu stealing keys", async () => {
    const user = userEvent.setup();
    const calls = renderRow();
    await user.click(screen.getByRole("button", { name: "选择工作区" }));
    await user.click(screen.getByRole("menuitem", { name: "新建文件夹" }));
    const name = screen.getByRole("textbox", { name: "新文件夹名称" });
    expect(name).toHaveFocus();
    // 字母不被菜单当作首字母跳转（「w」会跳到 wiki 那一项），空格不被当作选择。
    await user.keyboard("wiki notes");
    expect(name).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(calls.onCreateWorkspaceFolder).toHaveBeenCalledWith("wiki notes");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "选择工作区" }));
    await user.click(screen.getByRole("menuitem", { name: "使用已有文件夹…" }));
    expect(calls.onUseExistingWorkspace).toHaveBeenCalledTimes(1);
  });

  it("hides the branch on a remote Host and lists the Host's workspaces by name with the path below", async () => {
    const user = userEvent.setup();
    const calls = renderRow({ target: REMOTE, remoteDescription: DESCRIPTION });
    expect(screen.queryByRole("button", { name: "选择分支" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "选择工作区" })).toHaveTextContent("api-server");
    // 远端时运行位置只是一段文字，不能换。
    expect(screen.queryByRole("button", { name: "选择运行位置" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("运行位置")).toHaveTextContent("dev-box");
    await user.click(screen.getByRole("button", { name: "选择工作区" }));
    const menu = screen.getByRole("menu", { name: "选择工作区" });
    expect(within(menu).getByText("dev-box 上的工作区")).toBeInTheDocument();
    expect(within(menu).getByRole("menuitemradio", { name: /^api-server/ })).toHaveAttribute("aria-checked", "true");
    const web = within(menu).getByRole("menuitemradio", { name: /^web/ });
    expect(web).toHaveTextContent("/srv/web");
    await user.click(web);
    expect(calls.onSelectRemoteWorkspace).toHaveBeenCalledWith("web");
  });

  it("waits for the Host's workspaces before it has a description", async () => {
    const user = userEvent.setup();
    renderRow({ target: { kind: "remote", hostId: "dev", hostName: "dev-box" } });
    expect(screen.getByRole("button", { name: "选择工作区" })).toHaveTextContent("等待 Host 工作区");
    await user.click(screen.getByRole("button", { name: "选择工作区" }));
    expect(screen.queryAllByRole("menuitemradio")).toEqual([]);
  });

  it("shows the readiness dot and short label next to a Host that is not ready", () => {
    renderRow({ target: REMOTE, notReady: describeReadiness({ state: "connecting" }, "dev-box") });
    const location = screen.getByLabelText("运行位置");
    expect(location).toHaveTextContent("dev-box连接中");
    expect(location.querySelector("[data-tone]")).toHaveAttribute("data-tone", "pending");
  });

  it("shows only the run location for Chat", () => {
    renderRow({ target: REMOTE, remoteDescription: DESCRIPTION, locationOnly: true });
    const row = screen.getByLabelText("初始工作区与运行位置选择");
    expect(within(row).queryAllByRole("button")).toEqual([]);
    expect(within(row).getByLabelText("运行位置")).toHaveTextContent("dev-box");
  });
});
