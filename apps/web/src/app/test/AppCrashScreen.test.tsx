import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppCrashScreen } from "../AppCrashScreen";

it("offers a reload and keeps the technical details collapsed", async () => {
  const onReload = vi.fn();
  render(<AppCrashScreen error={new Error("kaput")} onReload={onReload} />);
  expect(screen.getByRole("alert")).toContainElement(screen.getByRole("heading", { name: "界面出错了" }));
  const details = screen.getByText("详情").closest("details")!;
  expect(details).not.toHaveAttribute("open");
  expect(details).toHaveTextContent("kaput");
  expect(screen.queryByRole("button", { name: "返回会话列表" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(onReload).toHaveBeenCalledOnce();
});

it("offers a way back to the session list when there is one", async () => {
  const onReload = vi.fn();
  const onHome = vi.fn();
  render(<AppCrashScreen error={new Error("kaput")} onReload={onReload} onHome={onHome} />);
  await userEvent.click(screen.getByRole("button", { name: "返回会话列表" }));
  expect(onHome).toHaveBeenCalledOnce();
  expect(onReload).not.toHaveBeenCalled();
});
