import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetFileOpeners } from "../components/files/file-openers";
import { MarkdownProse } from "../components/messages/MarkdownProse";
import { MarkdownHostContext } from "../components/messages/markdown/host";
import { OpenWithButton } from "../components/turn-tail/OpenWithButton";
import { TooltipProvider } from "../components/ui/Tooltip";
import { setupBridge } from "./helpers/bridge";

afterEach(() => resetFileOpeners());

describe("打开方式记忆在链接和路径上", () => {
  it("悬停提示写出记住的应用，右键弹文件菜单", async () => {
    const showArtifactContextMenu = vi.fn(async () => ({ shown: true }));
    setupBridge({
      "workspaces.listFileOpeners": async () => ({ csv: { id: "/Applications/Visual Studio Code.app", name: "Visual Studio Code" } }),
      "dialogs.showArtifactContextMenu": showArtifactContextMenu,
    });
    const { container } = render(
      <MarkdownHostContext.Provider value={{ workspaceRoot: "/ws", openPath: vi.fn() }}>
        <MarkdownProse content={"看 `data/a.csv`、[表格](data/b.csv) 和 `data/c.xlsx`"} />
      </MarkdownHostContext.Provider>,
    );
    const codes = () => Array.from(container.querySelectorAll<HTMLElement>("code.md-path"));
    await waitFor(() => expect(codes()).toHaveLength(2));
    const [code, other] = codes();
    await waitFor(() => expect(code).toHaveAttribute("title", "用 Visual Studio Code 打开"));
    expect(screen.getByRole("link", { name: /表格/ })).toHaveAttribute("title", "用 Visual Studio Code 打开");
    expect(other).toHaveAttribute("title", "用系统默认应用打开");

    await userEvent.pointer({ keys: "[MouseRight]", target: code });
    expect(showArtifactContextMenu).toHaveBeenCalledWith({ kind: "workspace_file", workspaceRoot: "/ws", relativePath: "data/a.csv" });
  });
});

describe("打开方式记忆在卡片按钮上", () => {
  const applications = [
    { id: "/Applications/wpsoffice.app", name: "WPS", default: true },
    { id: "/Applications/Visual Studio Code.app", name: "Visual Studio Code", default: false },
  ];

  it("主按钮用记住的应用，点击交给主进程按记忆打开", async () => {
    const onAction = vi.fn();
    render(
      <TooltipProvider>
        <OpenWithButton applications={applications} rememberedApp={{ id: "/old/Visual Studio Code.app", name: "Visual Studio Code" }}
          failed={false} loading={false} pending={false} chooseApplication onAction={onAction} onRefresh={vi.fn()} />
      </TooltipProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "用 Visual Studio Code 打开" }));
    expect(onAction).toHaveBeenCalledWith({ kind: "default" });
  });
});
