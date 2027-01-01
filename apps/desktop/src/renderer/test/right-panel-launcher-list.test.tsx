import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FolderTree } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import { RightPanelLauncherList } from "../components/right-panel/RightPanelLauncherList";

describe("RightPanelLauncherList", () => {
  it("names each row by its label and describes it with the one-line hint", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(
      <RightPanelLauncherList
        label="可添加的面板"
        caption="选择面板"
        items={[
          { id: "files", label: "文件", description: "浏览工作目录", icon: <FolderTree size={15} />, onClick: onOpen },
          { id: "docs", label: "MD 文档", description: "工作区里的 Markdown", icon: <FolderTree size={15} />, disabled: true },
        ]}
      />,
    );

    expect(screen.getByRole("navigation", { name: "可添加的面板" })).toBeInTheDocument();
    expect(screen.getByText("选择面板")).toBeInTheDocument();
    const files = screen.getByRole("button", { name: "文件" });
    expect(files).toHaveAccessibleDescription("浏览工作目录");
    expect(screen.getByRole("button", { name: "MD 文档" })).toBeDisabled();

    await user.click(files);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
