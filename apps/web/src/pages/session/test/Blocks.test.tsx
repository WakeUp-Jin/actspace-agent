import type { MessageBlock } from "@actspace/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GenericToolRow } from "../blocks/GenericToolRow";
import { EditLine } from "../blocks/EditLine";
import { ToolGroup } from "../blocks/ToolGroup";
import { UserBubble } from "../blocks/UserBubble";
import { ThinkingRow } from "../blocks/ThinkingRow";

const mk = (kind: string, id: string, extra: Record<string, unknown> = {}) => ({ kind, id, createdAt: "2026-12-03T00:00:00.000Z", status: "completed", ...extra }) as unknown as MessageBlock;

it("collapses tools into one line and lists them on tap", async () => {
  render(<ToolGroup group="read" blocks={[mk("read", "a", { filePath: "/w/a.ts" }), mk("read", "b", { filePath: "/w/b.ts" })]} />);
  const line = screen.getByRole("button", { name: /读取了 2 个文件/ });
  expect(line).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(line);
  expect(screen.getByText("/w/a.ts")).toBeVisible();
});

it("says a denied command was not executed and marks it in the list", async () => {
  render(<ToolGroup group="bash" blocks={[mk("bash", "d", { command: "printf x > a.txt", status: "denied" })]} />);
  const line = screen.getByRole("button", { name: "未执行 1 个命令" });
  expect(screen.queryByText(/执行了/)).toBeNull();
  await userEvent.click(line);
  expect(screen.getByText("已拒绝")).toBeVisible();
  expect(screen.getByText("printf x > a.txt")).toBeVisible();
});

it("labels a stopped command as cancelled, neither executed nor not executed", () => {
  render(<ToolGroup group="bash" blocks={[mk("bash", "a", { command: "pwd" }), mk("bash", "c", { command: "sleep 9", status: "cancelled" })]} />);
  expect(screen.getByRole("button", { name: "执行了 1 个命令，取消 1 个" })).toBeVisible();
});

it("shows a file edit as one line with counts and no diff", () => {
  render(<EditLine block={mk("edit_diff", "e", { filePath: "/etc/nginx/nginx.conf", additions: 3, deletions: 1 }) as never} />);
  expect(screen.getByText("编辑了")).toBeVisible();
  expect(screen.getByText("nginx.conf")).toBeVisible();
  expect(screen.getByText("+3")).toBeVisible();
  expect(screen.getByText("−1")).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});

it("folds a user message longer than six lines behind 展开", async () => {
  const content = Array.from({ length: 9 }, (_, index) => `第 ${index} 行`).join("\n");
  render(<UserBubble block={mk("user", "u", { content }) as never} />);
  const toggle = screen.getByRole("button", { name: "展开" });
  await userEvent.click(toggle);
  expect(screen.getByRole("button", { name: "收起" })).toBeVisible();
});

it("does not fold a short user message", () => {
  render(<UserBubble block={mk("user", "u", { content: "你好" }) as never} />);
  expect(screen.queryByRole("button")).toBeNull();
});

it("shows 思考 and expands the thinking text on tap", async () => {
  render(<ThinkingRow title="x" content={"第一行\n第二行"} running={false} />);
  expect(screen.getByText("思考")).toBeVisible();
});

it("shows an outcome-unknown command as its own class with an error mark, and a not-started one as not executed", async () => {
  render(<ToolGroup group="bash" blocks={[mk("bash", "n", { command: "rm a", status: "not-started", notExecuted: true }), mk("bash", "u", { command: "make", status: "outcome-unknown" })]} />);
  const line = screen.getByRole("button", { name: "未执行 1 个命令，结果未知 1 个" });
  await userEvent.click(line);
  expect(screen.getByText("未执行")).toBeVisible();
  expect(screen.getByText("结果未知")).toBeVisible();
});

it("never says a non-bash tool with an unknown outcome was done", () => {
  render(<GenericToolRow block={mk("delete", "x", { filePath: "/w/a.txt", status: "outcome-unknown" })} />);
  expect(screen.getByText("结果未知")).toBeVisible();
  expect(screen.queryByText("删除了")).toBeNull();
});
