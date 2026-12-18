import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { App } from "../App";
import { TooltipProvider } from "../components/ui/Tooltip";
import { mockHarnessEvolution } from "../mock/harness-evolution-fixture";
import { setupBridge } from "./helpers/bridge";
import { projectionFixture } from "./projection-fixture";

it("查看工程师轨迹后新建会话，沿用用户选中的项目，运行目录不参与项目探测", async () => {
  const user = userEvent.setup();
  const workspaceRoot = "D:/QA/我的项目";
  const internal = "D:/QA/.actspace/harness/evolution/runs/only-internal";
  const run = projectionFixture("mock-run-session");
  const git = vi.fn(async ({ workspaceRoot: path }: { workspaceRoot?: string }) => ({ status: "not_repository", workspaceRoot: path, branches: [] }));
  setupBridge({
    ...mockHarnessEvolution(),
    "app.getBootstrapState": async () => ({ appVersion: "test", dataRoot: "D:/QA/.actspace", sessionRoot: "D:/QA/sessions", logRoot: "D:/QA/logs", tmpRoot: "D:/QA/tmp", workspaceRoot }),
    "workspaces.list": async () => ({ version: 1, items: [{ id: "main", label: "我的项目", kind: "folder", path: workspaceRoot, order: 0 }] }),
    "workspaces.getGitContext": git,
    "sessions.listPage": async () => ({ items: [], groups: [], failed: 0, indexing: false }),
    "sessions.list": async () => [],
    "sessions.getPage": async () => ({ ...run, snapshot: { ...run.snapshot, workspaceRoot: internal, harnessEngineer: { runId: "only-internal" } } }),
  });
  render(<TooltipProvider><App /></TooltipProvider>);
  expect(await screen.findByLabelText("选择工作区")).toHaveTextContent("我的项目");
  await user.click(screen.getByRole("button", { name: /^Harness 自进化/ }));
  await user.click(await screen.findByRole("button", { name: "更多" }));
  await user.click(await screen.findByRole("menuitem", { name: "查看上次运行的轨迹" }));
  expect(await screen.findByPlaceholderText("这是 Harness 工程师的运行记录")).toBeDisabled();
  expect(screen.queryByLabelText("查看工作区环境")).toBeNull();
  await user.click(screen.getByRole("button", { name: "新建会话" }));
  await waitFor(() => expect(screen.getByLabelText("选择工作区")).toHaveTextContent("我的项目"));
  expect(git).toHaveBeenCalledWith({ workspaceRoot });
  expect(git).not.toHaveBeenCalledWith({ workspaceRoot: internal });
});

it("旧版本的分叉只有运行目录，没有工程师标记，复开后也不会把它当作工作区", async () => {
  const user = userEvent.setup();
  const workspaceRoot = "D:/QA/我的项目";
  const internal = "d:\\qa\\.actspace\\harness\\evolution\\runs\\old-fork";
  const item = { id: "old", title: "原来的分叉", workspaceRoot: internal, agentRunCount: 1, updatedAt: "2026-06-02T00:00:00.000Z" };
  const page = projectionFixture(item.id);
  const git = vi.fn(async () => ({ status: "not_repository", workspaceRoot, branches: [] }));
  const bootstrap = { appVersion: "test", dataRoot: "D:/QA/.actspace", sessionRoot: "D:/QA/sessions", logRoot: "D:/QA/logs", tmpRoot: "D:/QA/tmp", workspaceRoot };
  setupBridge({
    "workspaces.list": async () => ({ version: 1, items: [{ id: "main", label: "我的项目", kind: "folder", path: workspaceRoot, order: 0 }] }),
    "workspaces.getGitContext": git,
    "sessions.listPage": async () => ({ items: [item], groups: [], failed: 0, indexing: false }),
    "sessions.list": async () => [item],
    "sessions.getPage": async () => ({ ...page, snapshot: { ...page.snapshot, workspaceRoot: internal, lineage: { origin: "fork" } } }),
  });
  render(<TooltipProvider><App bootstrapState={bootstrap} /></TooltipProvider>);
  expect(await screen.findByPlaceholderText("这是 Harness 工程师的运行记录")).toBeDisabled();
  expect(screen.queryByLabelText("查看工作区环境")).toBeNull();
  const row = screen.getByRole("button", { name: item.title });
  const section = row.closest("section")!;
  expect(within(section).getByLabelText("在工作区中新建会话")).toBeDisabled();
  fireEvent.contextMenu(row, { clientX: 100, clientY: 80 });
  expect(await screen.findByRole("menuitem", { name: "分叉" })).toHaveAttribute("aria-disabled", "true");
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "新建会话" }));
  expect(await screen.findByLabelText("选择工作区")).toHaveTextContent("我的项目");
  expect(await screen.findByLabelText("查看工作区环境")).toBeEnabled();
  expect(git).not.toHaveBeenCalledWith({ workspaceRoot: internal });
});
