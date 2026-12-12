import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { hostStateLabel, hostStateTone, RunLocationMenu, type RunLocationMenuProps } from "../components/composer/RunLocationMenu";
import { capabilitiesOf, type RunTarget } from "../target/run-target";

const LOCAL: RunTarget = { kind: "local", branch: "main" };

type Overrides = Partial<Omit<RunLocationMenuProps, "open" | "onOpenChange" | "children">>;

function renderMenu(overrides: Overrides = {}) {
  const calls = { onSelectLocal: vi.fn(), onSelectWorktree: vi.fn() };
  const target = overrides.target ?? LOCAL;
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <RunLocationMenu
        open={open}
        onOpenChange={setOpen}
        target={target}
        runLocation={overrides.runLocation ?? "this_mac"}
        newWorktree={overrides.newWorktree ?? capabilitiesOf(target, { gitStatus: "ready" }).newWorktree}
        branch={overrides.branch ?? "main"}
        {...calls}
      >
        <button type="button">选择运行位置</button>
      </RunLocationMenu>
    );
  }
  render(<Harness />);
  return calls;
}

const mainMenu = () => screen.getByRole("menu", { name: "选择运行位置" });

afterEach(() => cleanup());

describe("RunLocationMenu", () => {
  it("lists only 本机 and 新建工作树 without any coming-soon entries, and selects 本机", async () => {
    const user = userEvent.setup();
    const calls = renderMenu();
    await user.click(screen.getByRole("button", { name: "选择运行位置" }));
    const menu = mainMenu();
    expect(within(menu).getByRole("menuitemradio", { name: "本机" })).toHaveAttribute("aria-checked", "true");
    expect(within(menu).queryByRole("menuitem", { name: /远端机器|连接/ })).not.toBeInTheDocument();
    const worktree = within(menu).getByRole("menuitemradio", { name: /新建工作树/ });
    expect(worktree).toHaveAttribute("aria-checked", "false");
    expect(worktree).toHaveTextContent("从 main 创建隔离分支");
    expect(document.body).not.toHaveTextContent("即将推出");
    expect(document.body).not.toHaveTextContent(/云端|Cloud|SSH/);

    await user.click(within(menu).getByRole("menuitemradio", { name: "本机" }));
    expect(calls.onSelectLocal).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("selects a new worktree on the local machine", async () => {
    const user = userEvent.setup();
    const calls = renderMenu({ runLocation: "worktree" });
    await user.click(screen.getByRole("button", { name: "选择运行位置" }));
    const worktree = screen.getByRole("menuitemradio", { name: /新建工作树/ });
    expect(worktree).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitemradio", { name: "本机" })).toHaveAttribute("aria-checked", "false");
    await user.click(worktree);
    expect(calls.onSelectWorktree).toHaveBeenCalledTimes(1);
  });

  it("disables 新建工作树 with the capability's reason", async () => {
    const user = userEvent.setup();
    const calls = renderMenu({ newWorktree: capabilitiesOf(LOCAL, { gitStatus: "no_head" }).newWorktree });
    await user.click(screen.getByRole("button", { name: "选择运行位置" }));
    const worktree = screen.getByRole("menuitemradio", { name: /新建工作树/ });
    expect(worktree).toHaveAttribute("aria-disabled", "true");
    expect(worktree).toHaveTextContent("需要先创建提交");
    await user.click(worktree);
    expect(calls.onSelectWorktree).not.toHaveBeenCalled();
  });

  it("on a remote target unchecks 本机 and disables 新建工作树 because remote machines do not support it", async () => {
    const user = userEvent.setup();
    const remote: RunTarget = { kind: "remote", hostId: "nas", hostName: "nas" };
    renderMenu({ target: remote, newWorktree: capabilitiesOf(remote).newWorktree });
    await user.click(screen.getByRole("button", { name: "选择运行位置" }));
    expect(screen.getByRole("menuitemradio", { name: "本机" })).toHaveAttribute("aria-checked", "false");
    const worktree = screen.getByRole("menuitemradio", { name: /新建工作树/ });
    expect(worktree).toHaveAttribute("aria-disabled", "true");
    expect(worktree).toHaveTextContent("远端机器暂不支持");
  });

  it("maps Host connection states to the readiness tone and label", () => {
    expect(hostStateTone("connected")).toBe("connected");
    expect(hostStateLabel("connected")).toBeNull();
    expect([hostStateTone("connecting"), hostStateLabel("connecting")]).toEqual(["pending", "连接中"]);
    expect([hostStateTone("offline"), hostStateLabel("offline")]).toEqual(["offline", "离线"]);
    expect([hostStateTone("revoked"), hostStateLabel("revoked")]).toEqual(["error", "需要重新配对"]);
    expect([hostStateTone("incompatible"), hostStateLabel("incompatible")]).toEqual(["error", "版本不兼容"]);
  });
});
