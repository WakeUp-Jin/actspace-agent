import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Switch } from "../components/ui/Switch";

function ControlledSwitch({ onChange, disabled }: { onChange?: (next: boolean) => void; disabled?: boolean }) {
  const [checked, setChecked] = useState(false);
  return <Switch checked={checked} disabled={disabled} ariaLabel="执行前确认" onChange={(next) => { onChange?.(next); setChecked(next); }} />;
}

describe("Switch", () => {
  it("is a named switch whose state follows clicks", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ControlledSwitch onChange={onChange} />);
    const control = screen.getByRole("switch", { name: "执行前确认" });
    expect(control).toHaveAttribute("type", "button");
    expect(control).not.toBeChecked();

    await user.click(control);
    expect(control).toBeChecked();
    await user.click(control);
    expect(control).not.toBeChecked();
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it("can be reached with Tab and toggled with Space or Enter", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ControlledSwitch onChange={onChange} />);
    const control = screen.getByRole("switch", { name: "执行前确认" });

    await user.tab();
    expect(control).toHaveFocus();
    await user.keyboard(" ");
    expect(control).toBeChecked();
    await user.keyboard("{Enter}");
    expect(control).not.toBeChecked();
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it("shows the state with the knob position and track colour, and keeps a visible focus ring", () => {
    const { rerender } = render(<Switch checked ariaLabel="执行前确认" onChange={() => {}} />);
    const control = screen.getByRole("switch", { name: "执行前确认" });
    expect(control).toHaveClass("bg-toggle-on");
    expect(control).not.toHaveClass("bg-toggle-off");
    expect(control.firstElementChild).toHaveClass("translate-x-4");
    // 写了 outline-none 就必须有替代样式；这里直接用和 Button 一样的实线轮廓。
    expect(control).toHaveClass("focus-visible:outline-2", "focus-visible:outline-focus-ring");
    expect(control.className).not.toContain("outline-none");

    rerender(<Switch checked={false} ariaLabel="执行前确认" onChange={() => {}} />);
    expect(control).toHaveClass("bg-toggle-off");
    expect(control).not.toHaveClass("bg-toggle-on");
    expect(control.firstElementChild).toHaveClass("translate-x-0.5");
  });

  // 关闭态的轨道色很浅（对白底 1.5:1），只靠底色看不出这里有个开关：轨道外沿加一圈 text-subtle 的描边。
  // text-subtle 在八种底色上 ≥ 3:1 由 check:frontend-theme 校验；真实浏览器里描边对底色的对比度由 test:control-bounds 量。
  it("outlines the track while off, and drops the outline while on", () => {
    const { rerender } = render(<Switch checked={false} ariaLabel="执行前确认" onChange={() => {}} />);
    const control = screen.getByRole("switch", { name: "执行前确认" });
    expect(control).toHaveClass("ring-1", "ring-inset", "ring-text-subtle");

    rerender(<Switch checked ariaLabel="执行前确认" onChange={() => {}} />);
    expect(control).toHaveClass("ring-1", "ring-inset", "ring-transparent");
    expect(control).not.toHaveClass("ring-text-subtle");
  });

  it("ignores the mouse and the keyboard while disabled", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<><ControlledSwitch disabled onChange={onChange} /><button type="button">下一个</button></>);
    const control = screen.getByRole("switch", { name: "执行前确认" });
    expect(control).toBeDisabled();

    await user.click(control);
    await user.tab();
    expect(screen.getByRole("button", { name: "下一个" })).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    expect(control).not.toBeChecked();
  });

  it("toggles once when the row it sits in is a label, whether the text or the switch is clicked", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<label><span>Thinking</span><ControlledSwitch onChange={onChange} /></label>);
    const control = screen.getByRole("switch", { name: "执行前确认" });

    await user.click(screen.getByText("Thinking"));
    expect(control).toBeChecked();
    await user.click(control);
    expect(control).not.toBeChecked();
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });
});
