import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkDirPicker } from "../components/space/dialogs/WorkDirPicker";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/Dialog";
import { splitPathForTruncation } from "../components/ui/PathText";
import { TooltipProvider } from "../components/ui/Tooltip";
import { setupBridge } from "./helpers/bridge";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const SITE = "/Users/mock/code/site";
const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

describe("splitPathForTruncation", () => {
  it.each([
    ["/Users/wakeup-jin/code/side-project/actspace-agent", "/Users/wakeup-jin/code", "/side-project", "/actspace-agent"],
    ["C:\\Users\\me\\code\\app", "C:\\Users\\me", "\\code", "\\app"],
    ["\\\\host\\share\\dir\\app", "\\\\host\\share", "\\dir", "\\app"],
    ["/a/b", "", "/a", "/b"],
    ["/tmp", "", "", "/tmp"],
    ["C:\\app", "", "C:", "\\app"],
    ["/a/b/c/", "/a", "/b", "/c/"],
    ["/", "", "", "/"],
    ["name", "", "", "name"],
  ])("%s", (path, head, parent, leaf) => {
    expect(splitPathForTruncation(path)).toEqual({ head, parent, leaf });
    expect(head + parent + leaf).toBe(path);
  });
});

function renderInDialog(value: string | null = SITE) {
  setupBridge();
  const onOpenChange = vi.fn();
  render(
    <TooltipProvider>
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>t</DialogTitle>
          <WorkDirPicker value={value} onChange={() => {}} />
        </DialogContent>
      </Dialog>
    </TooltipProvider>,
  );
  return { onOpenChange, trigger: screen.getByRole("button", { name: "工作目录" }) };
}

describe("工作目录的完整路径提示", () => {
  it("触发按钮悬浮显示完整路径，没有原生 title；菜单打开时不显示", async () => {
    const user = userEvent.setup();
    const { trigger } = renderInDialog();
    expect(trigger).not.toHaveAttribute("title");
    await user.hover(trigger);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(SITE);
    await user.click(trigger);
    await screen.findByRole("menu");
    await wait(450);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("相对路径的旧数据也能看全", async () => {
    const user = userEvent.setup();
    const { trigger } = renderInDialog("some/very/long/relative");
    await user.hover(trigger);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("some/very/long/relative");
  });

  it("键盘移到某一行显示它的路径；Esc 一次关掉菜单，对话框还在，回到按钮不弹提示", async () => {
    const user = userEvent.setup();
    const { trigger, onOpenChange } = renderInDialog(null);
    await waitFor(() => expect(trigger).toHaveTextContent("default-workspace"));
    act(() => trigger.focus());
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    const items = screen.getAllByRole("menuitemradio");
    expect(items[0]).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(items[1]).toHaveFocus();
    const tooltip = await screen.findByRole("tooltip");
    expect(items[1].textContent).toContain(tooltip.textContent ?? "missing");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(onOpenChange).not.toHaveBeenCalled();
    await waitFor(() => expect(trigger).toHaveFocus());
    await wait(450);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("悬浮某一行显示它的路径，选中照常", async () => {
    const user = userEvent.setup();
    const { trigger } = renderInDialog(null);
    await user.click(trigger);
    const row = await screen.findByRole("menuitemradio", { name: /site/ });
    await user.hover(row);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(SITE);
    await user.click(row);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});
