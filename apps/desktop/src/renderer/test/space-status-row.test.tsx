import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SpaceStatusRow } from "../components/space/session/SpaceStatusRow";

afterEach(() => cleanup());

describe("SpaceStatusRow", () => {
  it("成员显示「本机」、权限和上下文环，不显示工作目录", () => {
    render(<SpaceStatusRow local permissionControl={<span>权限</span>} snapshot={null} onOpenContext={vi.fn()} />);
    const row = screen.getByLabelText("输入区状态");
    expect(row).toHaveTextContent("本机");
    expect(row).toHaveTextContent("权限");
    expect(row).not.toHaveTextContent("默认工作区");
    expect(row.querySelector("svg.lucide-folder")).toBeNull();
    expect(screen.getByRole("button", { name: /打开上下文面板/ })).toBeInTheDocument();
  });

  it("服务器成员写它所在的服务，不写「本机」", () => {
    render(<SpaceStatusRow local place="EV2" permissionControl={null} snapshot={null} />);
    const row = screen.getByLabelText("输入区状态");
    expect(row).toHaveTextContent("EV2");
    expect(row).not.toHaveTextContent("本机");
  });

  it("协调 Agent 没有「本机」", () => {
    render(<SpaceStatusRow local={false} permissionControl={null} snapshot={null} onOpenContext={vi.fn()} />);
    expect(screen.getByLabelText("输入区状态")).not.toHaveTextContent("本机");
  });
});
