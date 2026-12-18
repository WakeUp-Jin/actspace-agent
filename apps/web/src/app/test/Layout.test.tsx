import { render, screen } from "@testing-library/react";
import { Layout } from "../Layout";

it("keeps the selected session mounted when crossing the split view breakpoint", () => {
  const page = (wide: boolean) => (
    <Layout wide={wide} list={<p>会话列表</p>} detail={<textarea aria-label="消息" />} />
  );
  const { rerender } = render(page(true));
  const draft = screen.getByRole("textbox");
  draft.focus();
  rerender(page(false));
  expect(screen.queryByText("会话列表")).not.toBeInTheDocument();
  expect(screen.getByRole("textbox")).toBe(draft);
  expect(draft).toHaveFocus();
  rerender(page(true));
  expect(screen.getByText("会话列表")).toBeVisible();
  expect(screen.getByRole("textbox")).toBe(draft);
  expect(draft).toHaveFocus();
});

it("keeps the list mounted on the home page and hides the wide placeholder on narrow screens", () => {
  const list = <input aria-label="新指令" />;
  const { rerender } = render(<Layout wide={false} list={list} detail={null} />);
  const input = screen.getByRole("textbox");
  rerender(<Layout wide list={list} detail={<p>空会话</p>} />);
  expect(screen.getByRole("textbox")).toBe(input);
  expect(screen.getByText("空会话")).toBeVisible();
  rerender(<Layout wide={false} list={list} detail={null} />);
  expect(screen.queryByText("空会话")).not.toBeInTheDocument();
  expect(screen.getByRole("textbox")).toBe(input);
});
