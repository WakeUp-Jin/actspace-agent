import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SpaceSummary } from "@actspace/shared";
import type { SpaceListState } from "../components/space/model/space-list-store";
import { TooltipProvider } from "../components/ui/Tooltip";
import { SpaceSidebarSection } from "../components/space/SpaceSidebarSection";
import { viewStore } from "../components/space/model/view-store";
import { setupBridge } from "./helpers/bridge";
import { SpaceToastHost, clearSpaceToast } from "../components/space/toast/space-toast";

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
      <SpaceToastHost />
    </TooltipProvider>,
  );
  return { onEnterSpace, onNewSpace, ...view };
}

beforeEach(() => { act(() => viewStore.reset()); retry.mockClear(); });
afterEach(() => { cleanup(); clearSpaceToast(); vi.restoreAllMocks(); });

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
  it("等你决定的数字优先于空，title 写件数", () => {
    ready([space("a", { awaitingDecision: 3, memberCount: 0 }), space("bb", { memberCount: 0 })]);
    renderSection();
    expect(screen.getByTitle("3 件等你决定")).toHaveTextContent("3");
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
    act(() => screen.getByRole("button", { name: /名字-a/ }).focus());
    await user.keyboard("{Enter}");
    expect(onEnterSpace).toHaveBeenCalledWith("a");
  });
});

describe("SpaceSidebarSection 已归档", () => {
  it("已归档的 Space 不在左栏，也没有「已归档」折叠行（去设置 › 归档里找）", () => {
    ready([space("a"), space("bb", { state: "archived" }), space("ccc", { state: "archived", awaitingDecision: 2 })]);
    renderSection("bb");
    expect(screen.getByRole("button", { name: /名字-a/ })).toBeInTheDocument();
    expect(screen.queryByText("名字-bb")).not.toBeInTheDocument();
    expect(screen.queryByText("名字-ccc")).not.toBeInTheDocument();
    expect(screen.queryByText("已归档")).not.toBeInTheDocument();
    expect(screen.queryByText("只读")).not.toBeInTheDocument();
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

describe("Space 行右键", () => {
  it("只复制右键目标的原始 Space ID，不进入该空间", async () => {
    ready([space("spc_a"), space("spc_b")]);
    const user = userEvent.setup();
    const { onEnterSpace } = renderSection("spc_a");
    await user.pointer({ target: screen.getByRole("button", { name: /名字-spc_b/ }), keys: "[MouseRight]" });
    await user.click(await screen.findByRole("menuitem", { name: "复制 Space ID" }));
    expect(await navigator.clipboard.readText()).toBe("spc_b");
    expect(onEnterSpace).not.toHaveBeenCalled();
  });

  it("键盘打开后 Esc 关菜单，归档可取消", async () => {
    const archive = vi.fn();
    setupBridge({ "spaces.previewArchive": () => ({ ok: true, value: { runningMembers: 0 } }), "spaces.archive": archive });
    ready([space("spc_b")]);
    const user = userEvent.setup();
    renderSection();
    await user.tab();
    await user.tab();
    const row = screen.getByRole("button", { name: /名字-spc_b/ });
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(await screen.findByRole("menuitem", { name: "复制 Space ID" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(row).toHaveFocus();
    await user.pointer({ target: row, keys: "[MouseRight]" });
    await user.click(await screen.findByRole("menuitem", { name: "归档…" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("名字-spc_b");
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(archive).not.toHaveBeenCalled();
  });

  it("剪贴板写入失败时通知用户", async () => {
    ready([space("spc_b")]);
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied"));
    renderSection();
    await user.pointer({ target: screen.getByRole("button", { name: /名字-spc_b/ }), keys: "[MouseRight]" });
    await user.click(await screen.findByRole("menuitem", { name: "复制 Space ID" }));
    expect(await screen.findByRole("status")).toHaveTextContent("复制失败");
    write.mockRestore();
  });
});
