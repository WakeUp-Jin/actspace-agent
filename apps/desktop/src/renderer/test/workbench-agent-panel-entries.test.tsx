import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import type { RunTarget } from "../target/run-target";
import { TestWorkbenchLayout } from "./helpers/workbench";

// 右侧「+」菜单的「子 Agent」「后台任务」只给运行在 Agent 服务器上的会话；本机会话的界面不加这两项。
const sessions = [{ id: "s1", title: "会话", updatedAt: new Date().toISOString(), agentRunCount: 0, workspaceRoot: "/tmp/workspace" }];

async function openObjectMenu(runTarget: RunTarget | undefined) {
  const user = userEvent.setup();
  render(
    <RightPanelProvider>
      <TestWorkbenchLayout sessions={sessions} activeSessionId="s1" title="会话" messages={[]} contextSnapshot={null} selectedWorkspaceRoot="/tmp/workspace" {...(runTarget ? { runTarget, targetLocked: true } : {})} />
    </RightPanelProvider>,
  );
  await user.click(screen.getAllByRole("button", { name: /右侧|面板/ }).at(-1)!);
  await user.click(await screen.findByRole("button", { name: "新建右侧面板对象" }));
}

describe("right panel + menu entries by run target", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => window.localStorage.clear());

  it("adds 子 Agent and 后台任务 for a remote Agent session", async () => {
    await openObjectMenu({ kind: "remote", hostId: "devbox", hostName: "开发机 devbox" });
    expect(await screen.findByRole("menuitem", { name: "子 Agent" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "后台任务" })).toBeInTheDocument();
  });

  it("keeps the local session's menu as it was", async () => {
    await openObjectMenu(undefined);
    await screen.findByRole("menu");
    expect(screen.queryByRole("menuitem", { name: "子 Agent" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "后台任务" })).not.toBeInTheDocument();
  });
});
