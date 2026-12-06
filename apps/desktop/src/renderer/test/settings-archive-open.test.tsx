import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SpaceSummary } from "@actspace/shared";
import type { SpaceListState } from "../components/space/model/space-list-store";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { TestWorkbenchLayout } from "./helpers/workbench";
import { setupBridge } from "./helpers/bridge";

let listState: SpaceListState & { retry: () => void };
vi.mock("../components/space/model/use-space-list", () => ({ useSpaceList: () => listState }));

const archivedSpace: SpaceSummary = {
  id: "old", name: "旧版结算页", avatar: 1, state: "archived", memberCount: 2, awaitingDecision: 0, createdAt: "2026-12-01T00:00:00Z",
};

beforeEach(() => {
  setupBridge();
  listState = { status: "ready", spaces: [archivedSpace], retry: vi.fn() };
});
afterEach(() => { cleanup(); });

describe("设置 › 归档 › Space 经外壳导航", () => {
  it("点「打开」离开设置，进入那个 Space", async () => {
    const user = userEvent.setup();
    render(
      <RightPanelProvider>
        <TestWorkbenchLayout sessions={[]} activeSessionId={null} title="" messages={[]} contextSnapshot={null} selectedWorkspaceRoot="/tmp/workspace" />
      </RightPanelProvider>,
    );
    await user.click(screen.getByRole("button", { name: "设置" }));
    const nav = await screen.findByRole("navigation", { name: "设置导航" }, { timeout: 10_000 });
    await user.click(within(nav).getByRole("button", { name: "归档" }));
    await user.click(await screen.findByRole("button", { name: "打开" }, { timeout: 10_000 }));
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "设置导航" })).not.toBeInTheDocument());
  }, 20_000);
});
