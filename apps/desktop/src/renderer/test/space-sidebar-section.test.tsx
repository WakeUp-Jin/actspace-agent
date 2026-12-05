import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SpaceSummary } from "@actspace/shared";
import type { SpaceListState } from "../components/space/model/space-list-store";
import { TooltipProvider } from "../components/ui/Tooltip";
import { SpaceSidebarSection } from "../components/space/SpaceSidebarSection";
import { viewActions, viewStore } from "../components/space/model/view-store";

let listState: SpaceListState & { retry: () => void };
vi.mock("../components/space/model/use-space-list", () => ({ useSpaceList: () => listState }));

const retry = vi.fn();
const space = (id: string, patch: Partial<SpaceSummary> = {}): SpaceSummary => ({
  id, name: `名字-${id}`, avatar: 0, state: "active", memberCount: 2, awaitingDecision: 0, createdAt: `2026-12-0${id.length}T00:00:00Z`, ...patch,
});
const ready = (spaces: SpaceSummary[]) => { listState = { status: "ready", spaces, retry }; };

function renderSection(activeSpaceId: string | null = null) {
  const onEnterSpace = vi.fn();
  const onNewSpace = vi.fn();
  const view = render(
    <TooltipProvider delayDuration={0}>
      <SpaceSidebarSection activeSpaceId={activeSpaceId} onEnterSpace={onEnterSpace} onNewSpace={onNewSpace} />
    </TooltipProvider>,
  );
  return { onEnterSpace, onNewSpace, ...view };
}

beforeEach(() => { act(() => viewStore.reset()); retry.mockClear(); });
afterEach(() => cleanup());

describe("SpaceSidebarSection 悬停提示", () => {
  it("悬停显示 Space 名和完整工作目录，Esc 关闭", async () => {
    ready([space("a", { workDir: "/Users/me/code/some/very/long/path/checkout-web" })]);
    const user = userEvent.setup();
    renderSection();
    await user.hover(screen.getByRole("button", { name: /名字-a/ }));
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent("名字-a");
    expect(tip).toHaveTextContent("/Users/me/code/some/very/long/path/checkout-web");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("键盘聚焦也显示；没有路径时写「默认工作区」", async () => {
    ready([space("a")]);
    const user = userEvent.setup();
    renderSection();
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: /名字-a/ })).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("默认工作区");
  });
});

describe("SpaceSidebarSection 徽标", () => {
  it("等你决定的数字优先于只读和空，title 写件数", () => {
    ready([space("a", { awaitingDecision: 3, memberCount: 0 }), space("bb", { memberCount: 0 }), space("ccc", { state: "archived" })]);
    renderSection();
    expect(screen.getByTitle("3 件等你决定")).toHaveTextContent("3");
    expect(screen.getByText("空")).toBeInTheDocument();
    expect(screen.queryByText("只读")).not.toBeInTheDocument();
  });

  it("没有等你决定时：已归档显示只读，没有成员显示空，其余不显示徽标", async () => {
    ready([space("a"), space("bb", { memberCount: 0 }), space("ccc", { state: "archived", memberCount: 0 })]);
    const user = userEvent.setup();
    renderSection();
    expect(screen.getAllByText("空")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: /已归档/ }));
    expect(screen.getByText("只读")).toBeInTheDocument();
    expect(screen.getAllByText("空")).toHaveLength(1);
  });

  it("点行进入 Space，当前行标 aria-current，点「+」新建", async () => {
    ready([space("a"), space("bb")]);
    const user = userEvent.setup();
    const { onEnterSpace, onNewSpace } = renderSection("bb");
    expect(screen.getByRole("button", { name: /名字-bb/ })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: /名字-a/ })).not.toHaveAttribute("aria-current");
    await user.click(screen.getByRole("button", { name: /名字-a/ }));
    expect(onEnterSpace).toHaveBeenCalledWith("a");
    await user.click(screen.getByRole("button", { name: "新建 Space" }));
    expect(onNewSpace).toHaveBeenCalledTimes(1);
  });

  it("键盘回车可以进入 Space", async () => {
    ready([space("a")]);
    const user = userEvent.setup();
    const { onEnterSpace } = renderSection();
    screen.getByRole("button", { name: /名字-a/ }).focus();
    await user.keyboard("{Enter}");
    expect(onEnterSpace).toHaveBeenCalledWith("a");
  });
});

describe("SpaceSidebarSection 已归档", () => {
  it("没有归档就没有折叠行；有归档默认收起并显示数量", async () => {
    ready([space("a")]);
    const first = renderSection();
    expect(screen.queryByText("已归档")).not.toBeInTheDocument();
    first.unmount();
    ready([space("a"), space("bb", { state: "archived" }), space("ccc", { state: "archived" })]);
    const user = userEvent.setup();
    renderSection();
    const fold = screen.getByRole("button", { name: /已归档/ });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(fold).toHaveTextContent("2");
    expect(screen.queryByText("名字-bb")).not.toBeInTheDocument();
    await user.click(fold);
    expect(screen.getByText("名字-bb")).toBeInTheDocument();
    await user.click(fold);
    expect(screen.queryByText("名字-bb")).not.toBeInTheDocument();
  });

  it("expandArchived 每调用一次就自动展开；用户收起后没有新信号就保持收起", async () => {
    ready([space("a"), space("bb", { state: "archived" })]);
    const user = userEvent.setup();
    renderSection();
    const fold = screen.getByRole("button", { name: /已归档/ });
    act(() => viewActions.expandArchived());
    expect(fold).toHaveAttribute("aria-expanded", "true");
    await user.click(fold);
    expect(fold).toHaveAttribute("aria-expanded", "false");
    act(() => viewActions.expandArchived());
    expect(fold).toHaveAttribute("aria-expanded", "true");
  });

  it("挂载时已有的旧信号不会让它一开始就展开", () => {
    act(() => viewActions.expandArchived());
    ready([space("a"), space("bb", { state: "archived" })]);
    renderSection();
    expect(screen.getByRole("button", { name: /已归档/ })).toHaveAttribute("aria-expanded", "false");
  });
});

describe("SpaceSidebarSection 加载、失败、空", () => {
  it("加载中一行提示", () => {
    listState = { status: "loading", spaces: [], retry };
    renderSection();
    expect(screen.getByText("加载中…")).toBeInTheDocument();
  });

  it("读取失败写原因并可以重试", async () => {
    listState = { status: "error", spaces: [], message: "连接断了", retry };
    const user = userEvent.setup();
    renderSection();
    expect(screen.getByRole("alert")).toHaveTextContent("读取失败：连接断了");
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("空列表只留小标题和「+」", () => {
    ready([]);
    renderSection();
    expect(screen.getByText("Space")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建 Space" })).toBeInTheDocument();
    expect(screen.queryByText("加载中…")).not.toBeInTheDocument();
    expect(screen.queryByText("已归档")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});
