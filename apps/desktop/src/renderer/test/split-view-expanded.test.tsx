import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { SplitView } from "../components/SplitView";

function renderSplit(rightExpanded: boolean, props: Partial<ComponentProps<typeof SplitView>> = {}) {
  return render(
    <SplitView
      left={<div>left</div>}
      main={<div>main-chat</div>}
      right={<div>right-docs</div>}
      leftWidth={240}
      rightWidth={420}
      rightExpanded={rightExpanded}
      leftBounds={{ minWidth: 200, maxWidth: 400 }}
      rightBounds={{ minWidth: 320, maxWidth: 800 }}
      minMainWidth={360}
      leftSeparatorLabel="左"
      rightSeparatorLabel="右"
      onContainerWidthChange={() => undefined}
      onLeftResize={() => undefined}
      onRightResize={() => undefined}
      {...props}
    />,
  );
}

// 组件里写的是 `minmax(0, 1fr)`；从 style 读回来是 `minmax(0px, 1fr)`，jsdom 31 和 Chrome 都这样补单位。
describe("SplitView 右栏展开", () => {
  it("展开时主区折成 0 宽但保持挂载，右栏撑满，右分隔条消失", () => {
    const { container } = renderSplit(true);
    expect((container.firstElementChild as HTMLElement).style.gridTemplateColumns).toBe("240px 0px minmax(0px, 1fr)");
    expect(screen.getByText("main-chat")).toBeInTheDocument();
    expect(screen.getByText("main-chat").parentElement).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("separator", { name: "右" })).toBeNull();
  });

  it("不展开时是常规三栏", () => {
    const { container } = renderSplit(false);
    expect((container.firstElementChild as HTMLElement).style.gridTemplateColumns).toBe("240px minmax(0px, 1fr) 420px");
    expect(screen.getByRole("separator", { name: "右" })).toBeInTheDocument();
  });
});

describe("SplitView 分隔条", () => {
  it("左栏拖动可越过展开最小宽度触发隐藏，键盘 Home 仍停在展开下限", () => {
    const onLeftResize = vi.fn();
    const onLeftKeyResize = vi.fn();
    renderSplit(false, { onLeftResize, onLeftKeyResize });
    const handle = screen.getByRole("separator", { name: "左" });
    fireEvent.keyDown(handle, { key: "Home" });
    expect(onLeftKeyResize).toHaveBeenCalledWith(200);
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 240 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 148 });
    fireEvent.pointerUp(window, { pointerId: 1 });
    expect(onLeftResize).toHaveBeenLastCalledWith(148);
  });

  it.each(["左", "右"])("从输入框点击%s分隔条后可直接按方向键调整", async (side) => {
    const user = userEvent.setup();
    const onLeftResize = vi.fn();
    const onRightResize = vi.fn();
    renderSplit(false, { main: <input />, onLeftResize, onRightResize });
    await user.click(screen.getByRole("textbox"));
    const handle = screen.getByRole("separator", { name: side });
    const focus = vi.spyOn(handle, "focus");
    await user.click(handle);
    // 鼠标点的聚焦不带键盘焦点样式，否则第一次拖动会冒出浏览器的焦点框。
    expect(focus).toHaveBeenCalledWith({ preventScroll: true, focusVisible: false });
    expect(handle).toHaveFocus();
    await user.keyboard(side === "左" ? "{ArrowLeft}" : "{ArrowRight}");
    if (side === "左") {
      expect(onLeftResize).toHaveBeenCalledWith(224);
    } else {
      expect(onRightResize).toHaveBeenCalledWith(404);
    }
  });
});
