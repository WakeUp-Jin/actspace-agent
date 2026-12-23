import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Sheet } from "../Sheet";
import { Button } from "../Button";
import { ToastProvider, useToast } from "../Toast";

afterEach(() => { vi.unstubAllGlobals(); });

it("lets readers dismiss a persistent update prompt without refreshing", async () => {
  const run = vi.fn();
  function Prompt() {
    const toast = useToast();
    return <Button onClick={() => toast.show("有新版本", { sticky: true, action: { label: "刷新", run } })}>提示更新</Button>;
  }
  render(<ToastProvider><Prompt /></ToastProvider>);
  const trigger = screen.getByRole("button", { name: "提示更新" });
  await userEvent.click(trigger);
  await userEvent.click(screen.getByRole("button", { name: "关闭提示" }));
  expect(run).not.toHaveBeenCalled();
  expect(screen.queryByText("有新版本")).not.toBeInTheDocument();
  await userEvent.click(trigger);
  await userEvent.click(screen.getByRole("button", { name: "刷新" }));
  expect(run).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("有新版本")).not.toBeInTheDocument();
});

function Nested() {
  const [outer, setOuter] = useState(false);
  const [inner, setInner] = useState(false);
  return (
    <>
      <Button onClick={() => setOuter(true)}>打开</Button>
      <Sheet open={outer} onOpenChange={setOuter} title="外层">
        <Button onClick={() => setInner(true)}>再打开</Button>
        <Sheet open={inner} onOpenChange={setInner} title="内层"><p>内容</p></Sheet>
      </Sheet>
    </>
  );
}

it.each([false, true])("only dismisses a deliberate downward header swipe on narrow screens (wide=%s)", wide => {
  vi.stubGlobal("matchMedia", () => ({ matches: wide, addEventListener() {}, removeEventListener() {} }));
  const change = vi.fn();
  render(<Sheet open onOpenChange={change} title="审批"><p>审批内容</p></Sheet>);
  const swipe = (target: HTMLElement, x: number, y: number) => {
    const touches = [{ clientX: 40, clientY: 100 }];
    fireEvent.touchStart(target, { touches, changedTouches: touches });
    fireEvent.touchEnd(target, { changedTouches: [{ clientX: x, clientY: y }] });
  };
  const title = screen.getByText("审批");
  swipe(screen.getByText("审批内容"), 40, 220);
  swipe(title, 40, 115);
  swipe(title, 140, 175);
  swipe(title, 40, 20);
  expect(change).not.toHaveBeenCalled();
  swipe(title, 44, 190);
  if (wide) expect(change).not.toHaveBeenCalled();
  else expect(change).toHaveBeenCalledExactlyOnceWith(false);
});

it("closes only the top sheet on Escape and returns focus to the trigger", async () => {
  const user = userEvent.setup();
  render(<Nested />);
  const trigger = screen.getByRole("button", { name: "打开" });
  await user.click(trigger);
  await user.click(screen.getByRole("button", { name: "再打开" }));
  expect(screen.getByRole("dialog", { name: "内层" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "内层" })).not.toBeInTheDocument();
  expect(screen.getByRole("dialog", { name: "外层" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() => expect(trigger).toHaveFocus());
});
