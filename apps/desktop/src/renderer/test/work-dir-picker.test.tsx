import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { isAbsoluteWorkDir, WorkDirPicker } from "../components/space/dialogs/WorkDirPicker";
import { TooltipProvider } from "../components/ui/Tooltip";
import { setupBridge } from "./helpers/bridge";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Harness({ initial, onChange }: { initial: string | null; onChange?: (next: string | null) => void }) {
  const [value, setValue] = useState<string | null>(initial);
  return <TooltipProvider><WorkDirPicker value={value} onChange={(next) => { setValue(next); onChange?.(next); }} /></TooltipProvider>;
}

describe("isAbsoluteWorkDir", () => {
  it("认 POSIX、Windows 盘符和 UNC，不认相对路径", () => {
    expect(["/a/b", "C:\\a", "D:/a", "\\\\host\\share"].every(isAbsoluteWorkDir)).toBe(true);
    expect(["new-project", "jink-test", "./a", ""].some(isAbsoluteWorkDir)).toBe(false);
  });
});

describe("WorkDirPicker", () => {
  it("null 显示默认工作区和它的路径；旧数据相对路径显示警告", async () => {
    setupBridge();
    const { unmount } = render(<Harness initial={null} />);
    const trigger = screen.getByRole("button", { name: "工作目录" });
    await waitFor(() => expect(trigger).toHaveTextContent("/Documents/ActSpace/default-workspace"));
    expect(trigger).toHaveTextContent("默认工作区");
    unmount();
    render(<Harness initial="jink-test" />);
    await act(async () => {});
    expect(screen.getByRole("button", { name: "工作目录" })).toHaveTextContent("找不到这个文件夹，重新选一个");
  });

  it("选最近使用的项、使用已有文件夹、新建文件夹都会 onChange", async () => {
    setupBridge();
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={null} onChange={onChange} />);
    const open = () => user.click(screen.getByRole("button", { name: "工作目录" }));

    await open();
    await user.click(await screen.findByRole("menuitemradio", { name: /site/ }));
    expect(onChange).toHaveBeenLastCalledWith("/Users/mock/code/site");

    await open();
    await user.click(await screen.findByRole("menuitem", { name: "使用已有文件夹…" }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("/Users/mock/code/picked-folder"));

    await open();
    await user.click(await screen.findByRole("menuitem", { name: "新建文件夹" }));
    await user.type(await screen.findByRole("textbox", { name: "新文件夹名称" }), "fresh");
    await user.click(screen.getByRole("button", { name: "创建" }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("/Users/mock/code/picked-folder/fresh"));
  });

  it("新建文件夹失败时在触发器下写原因", async () => {
    setupBridge({ "workspaces.createFolder": () => ({ error: "目录已存在。" }) });
    const user = userEvent.setup();
    render(<Harness initial={null} />);
    await user.click(screen.getByRole("button", { name: "工作目录" }));
    await user.click(await screen.findByRole("menuitem", { name: "新建文件夹" }));
    await user.type(await screen.findByRole("textbox", { name: "新文件夹名称" }), "x");
    await user.click(screen.getByRole("button", { name: "创建" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("目录已存在。");
  });
});
