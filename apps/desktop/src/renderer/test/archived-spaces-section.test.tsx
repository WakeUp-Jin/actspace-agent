import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SpaceSummary } from "@actspace/shared";
import type { SpaceListState } from "../components/space/model/space-list-store";
import { ArchivedSpacesSection } from "../components/settings/sections/ArchivedSpacesSection";
import { SpaceNavContext, type SpaceNav } from "../components/space/nav/space-nav-context";
import { clearSpaceToast, SpaceToastHost } from "../components/space/toast/space-toast";
import { setupBridge } from "./helpers/bridge";

let listState: SpaceListState & { retry: () => void };
vi.mock("../components/space/model/use-space-list", () => ({ useSpaceList: () => listState }));

const space = (id: string, patch: Partial<SpaceSummary> = {}): SpaceSummary => ({
  id, name: `名字-${id}`, avatar: 1, state: "archived", memberCount: 2, awaitingDecision: 0, createdAt: "2026-12-01T00:00:00Z", ...patch,
});
const ready = (spaces: SpaceSummary[]) => { listState = { status: "ready", spaces, retry: vi.fn() }; };

function renderSection() {
  const nav: SpaceNav = { openSpace: vi.fn(), openRoster: vi.fn(), openNewSpace: vi.fn(), openChannelSettings: vi.fn(), openHostSettings: vi.fn() };
  render(
    <SpaceNavContext.Provider value={nav}>
      <ArchivedSpacesSection />
      <SpaceToastHost />
    </SpaceNavContext.Provider>,
  );
  return nav;
}

beforeEach(() => { ready([]); });
afterEach(() => { cleanup(); clearSpaceToast(); });

describe("设置 › 归档 › Space", () => {
  it("没有已归档的 Space：整组不显示", () => {
    ready([space("a", { state: "active" })]);
    renderSection();
    expect(screen.queryByRole("heading", { name: "Space" })).not.toBeInTheDocument();
  });

  it("只列已归档的 Space，写工作目录和成员数；「打开」进那个 Space", async () => {
    ready([space("a", { state: "active" }), space("old", { workDir: "/Users/me/code/shop" }), space("bare", { memberCount: 0 })]);
    const user = userEvent.setup();
    const nav = renderSection();
    expect(screen.getByRole("heading", { name: "Space", level: 3 })).toBeInTheDocument();
    expect(screen.queryByText("名字-a")).not.toBeInTheDocument();
    expect(screen.getByText("名字-old")).toBeInTheDocument();
    expect(screen.getByText("/Users/me/code/shop")).toBeInTheDocument();
    expect(screen.getByText("默认工作区")).toBeInTheDocument();
    expect(screen.getByText("0 个成员")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "打开" })[0]!);
    expect(nav.openSpace).toHaveBeenCalledTimes(1);
  });

  it("「取回」调后端并 toast", async () => {
    const restore = vi.fn(() => ({ ok: true as const, value: {} }));
    setupBridge({ "spaces.restore": restore });
    ready([space("old")]);
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("button", { name: "取回" }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith("old"));
    expect(await screen.findByText("已取回「名字-old」")).toBeInTheDocument();
  });
});
