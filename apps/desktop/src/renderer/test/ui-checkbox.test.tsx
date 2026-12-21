import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { CheckMark, Checkbox } from "../components/ui/Checkbox";

function ControlledCheckbox({ onChange, disabled, ariaLabel }: { onChange?: (next: boolean) => void; disabled?: boolean; ariaLabel?: string }) {
  const [checked, setChecked] = useState(false);
  return <Checkbox checked={checked} disabled={disabled} ariaLabel={ariaLabel} onChange={(next) => { onChange?.(next); setChecked(next); }} />;
}

describe("Checkbox", () => {
  it("is a native checkbox named by the label it sits in, and follows clicks on the box or the text", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<label><ControlledCheckbox onChange={onChange} />包含未暂存的变更</label>);
    const control = screen.getByRole("checkbox", { name: "包含未暂存的变更" });
    expect(control.tagName).toBe("INPUT");
    expect(control).not.toBeChecked();

    await user.click(control);
    expect(control).toBeChecked();
    await user.click(screen.getByText("包含未暂存的变更"));
    expect(control).not.toBeChecked();
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it("takes its name from ariaLabel when there is no visible text", () => {
    render(<ControlledCheckbox ariaLabel="选择这一行" />);
    expect(screen.getByRole("checkbox", { name: "选择这一行" })).toBeInTheDocument();
  });

  it("can be reached with Tab and toggled with Space", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<label><ControlledCheckbox onChange={onChange} />跟随最新</label>);
    const control = screen.getByRole("checkbox", { name: "跟随最新" });

    await user.tab();
    expect(control).toHaveFocus();
    await user.keyboard(" ");
    expect(control).toBeChecked();
    await user.keyboard(" ");
    expect(control).not.toBeChecked();
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it("draws the box from the checked prop and puts the focus ring on the box, not on the hidden input", () => {
    const { container, rerender } = render(<Checkbox checked ariaLabel="跟随最新" onChange={() => {}} />);
    const control = screen.getByRole("checkbox", { name: "跟随最新" });
    const mark = control.nextElementSibling as HTMLElement;
    // 原生输入框是透明的，盖住整个方块：点方块就是点它。
    expect(control).toHaveClass("peer", "absolute", "inset-0", "opacity-0");
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(mark).toHaveClass("border-action", "bg-action", "text-on-action");
    expect(mark).toHaveClass("peer-focus-visible:outline-2", "peer-focus-visible:outline-focus-ring", "peer-disabled:opacity-50");
    expect(container.querySelector("svg")).not.toBeNull();

    rerender(<Checkbox checked={false} ariaLabel="跟随最新" onChange={() => {}} />);
    expect(mark).toHaveClass("border-line-strong", "bg-surface");
    expect(mark).not.toHaveClass("bg-action");
    expect(container.querySelector("svg")).toBeNull();
  });

  it("stays as the parent last said when the parent does not accept the change", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Checkbox checked ariaLabel="跟随最新" onChange={onChange} />);
    const control = screen.getByRole("checkbox", { name: "跟随最新" });

    await user.click(control);
    expect(onChange).toHaveBeenCalledWith(false);
    expect(control).toBeChecked();
    expect(control.nextElementSibling).toHaveClass("bg-action");
  });

  it("ignores the mouse and the keyboard while disabled", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<><label><ControlledCheckbox disabled onChange={onChange} />跟随最新</label><button type="button">下一个</button></>);
    const control = screen.getByRole("checkbox", { name: "跟随最新" });
    expect(control).toBeDisabled();

    await user.click(control);
    await user.click(screen.getByText("跟随最新"));
    await user.tab();
    expect(screen.getByRole("button", { name: "下一个" })).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    expect(control).not.toBeChecked();
  });
});

describe("CheckMark", () => {
  it("is decoration only: hidden from assistive technology, with a tick when checked and a grey look when muted", () => {
    const { container, rerender } = render(<CheckMark checked />);
    const mark = container.firstElementChild as HTMLElement;
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(mark).toHaveClass("h-3.5", "w-3.5", "rounded-act-xs", "border-action", "bg-action");
    expect(mark.querySelector("svg")).not.toBeNull();

    rerender(<CheckMark checked={false} />);
    expect(mark).toHaveClass("border-line-strong", "bg-surface");
    expect(mark.querySelector("svg")).toBeNull();

    rerender(<CheckMark checked muted />);
    expect(mark).toHaveClass("border-line", "bg-surface-subtle", "text-text-faint");
    expect(mark).not.toHaveClass("bg-action");
    expect(mark.querySelector("svg")).not.toBeNull();
  });
});
