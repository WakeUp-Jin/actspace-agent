import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { SessionListItem, WorkspaceEntry } from "@actspace/shared";
import { TestSidebar } from "./helpers/workbench";
import { setupBridge } from "./helpers/bridge";

const NOW = new Date().toISOString();
const WORKSPACES: WorkspaceEntry[] = [{ id: "ws-a", kind: "folder", label: "alpha", path: "/w/alpha", order: 0, createdAt: NOW, updatedAt: NOW }];

const item = (id: string, title: string, extra: Partial<SessionListItem> = {}): SessionListItem =>
  ({ id, title, workspaceRoot: "/w/alpha", updatedAt: NOW, agentRunCount: 1, ...extra });

function renderSidebar(sessions: SessionListItem[], props: Partial<Parameters<typeof TestSidebar>[0]> = {}) {
  setupBridge({}, "space");
  return render(<TestSidebar sessions={sessions} workspaces={WORKSPACES} activeSessionId={null} mode="expanded" view="chat" {...props} />);
}

describe("左栏入口", () => {
  it("新建会话、新建 Space、Agent 名册都在顶部；点名册切到 roster 视图，名册个数写在行尾", async () => {
    const onSelectView = vi.fn();
    const onNewSpace = vi.fn();
    renderSidebar([], { onSelectView, onNewSpace });
    const user = userEvent.setup();
    await user.click(screen.getAllByRole("button", { name: "新建 Space" })[0]!);
    expect(onNewSpace).toHaveBeenCalled();
    const roster = await screen.findByRole("button", { name: /Agent 名册/ });
    await waitFor(() => expect(within(roster).getByLabelText(/个 Agent/)).toBeInTheDocument());
    await user.click(roster);
    expect(onSelectView).toHaveBeenCalledWith("roster");
  });

  it("在名册里时，名册入口高亮，普通会话不显示选中态", () => {
    renderSidebar([item("s1", "Alpha one")], { view: "roster", activeSessionId: "s1" });
    expect(screen.getByRole("button", { name: /Agent 名册/ })).toHaveAttribute("aria-current", "page");
    expect(document.querySelector('.session-row[data-session-id="s1"]')?.className ?? "").not.toMatch(/selected|active/);
  });
});

describe("会话行的 Agent", () => {
  it("属于 Agent 的会话行首是它的头像、标题后写它的名字；已删除的写「已删除的 Agent」", async () => {
    const { container } = renderSidebar([
      item("s1", "修结算页", { ownerAgentId: "agt_fe" }),
      item("s2", "旧会话", { ownerAgentId: "agt_gone" }),
      item("s3", "普通会话一条"),
    ]);
    const row1 = container.querySelector<HTMLElement>('.session-row[data-session-id="s1"]')!;
    const row2 = container.querySelector<HTMLElement>('.session-row[data-session-id="s2"]')!;
    const row3 = container.querySelector<HTMLElement>('.session-row[data-session-id="s3"]')!;
    await waitFor(() => expect(within(row1).getByText("前端 Agent")).toBeInTheDocument());
    expect(row1.querySelector('[data-agent-avatar="agt_fe"]')).not.toBeNull();
    await waitFor(() => expect(within(row2).getByText("已删除的 Agent")).toBeInTheDocument());
    expect(row2.querySelector('[data-agent-avatar="agt_gone"] img')?.className).toContain("grayscale");
    expect(row3.querySelector("[data-agent-avatar]")).toBeNull();
  });

  it("带 space 字段的会话（Space 里的成员会话）不进会话列表", () => {
    const { container } = renderSidebar([
      item("s1", "普通会话"),
      item("sp1", "Space 里的工作记录", { space: { spaceId: "spc_checkout", role: "worker" } }),
    ]);
    expect(container.querySelector('.session-row[data-session-id="s1"]')).not.toBeNull();
    expect(container.querySelector('.session-row[data-session-id="sp1"]')).toBeNull();
  });
});
