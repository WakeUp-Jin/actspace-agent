import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceModel } from "../components/space/model/space-store";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { selectSpaceUi, viewStore } from "../components/space/model/view-store";
import { MembersPanel } from "../components/space/panel/MembersPanel";
import { StatusPills } from "../components/space/dock/StatusPills";
import { SPACE_ID, makeDetail, makeMember, makeModel, makeTask } from "./space-panel-fixtures";

const h = vi.hoisted(() => ({ model: null as unknown as SpaceModel, actions: { retry: vi.fn() }, renders: new Map<string, number>() }));
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => h.actions,
}));
vi.mock("../components/space/avatar/AgentAvatar", () => ({
  AgentAvatar: ({ id, awaiting, working }: { id: string; awaiting?: boolean; working?: boolean }) => {
    h.renders.set(id, (h.renders.get(id) ?? 0) + 1);
    return <span data-agent-avatar={id} data-awaiting={awaiting ? "1" : "0"} data-working={working ? "1" : "0"} />;
  },
  SpaceAvatar: () => null,
}));
vi.mock("../components/space/dialogs/AddMemberDialog", () => ({
  AddMemberDialog: ({ open, memberAgentIds }: { open: boolean; memberAgentIds: string[] }) => (open ? <div role="dialog">加成员弹窗 {memberAgentIds.join(",")}</div> : null),
}));
vi.mock("../components/space/dialogs/MemberSettingsDialog", () => ({
  MemberSettingsDialog: ({ member }: { member: { name: string } }) => <div role="dialog">设置 {member.name}</div>,
}));
vi.mock("../components/space/dialogs/RemoveMemberDialog", () => ({
  RemoveMemberDialog: ({ member }: { member: { name: string } }) => <div role="dialog">移出 {member.name}</div>,
}));

const members = [
  makeMember("fe", { name: "前端", status: "working" }),
  makeMember("be", { name: "后端", status: "awaiting-decision" }),
  makeMember("qa", { name: "测试", status: "has-result" }),
  makeMember("loc", { name: "临时工", status: "idle", local: true }),
];
const board = { spaceId: SPACE_ID, version: 1, notices: [], tasks: [makeTask("T1", "fe", { title: "做登录页", status: "in-progress" }), makeTask("T2", "qa", { title: "写用例", status: "done" })] };

beforeEach(() => {
  viewStore.reset();
  h.renders.clear();
  h.model = makeModel({ detail: makeDetail(members), board });
});
afterEach(cleanup);

const groupOrder = () => Array.from(document.querySelectorAll("[data-group]")).map((el) => el.getAttribute("data-group"));

describe("MembersPanel", () => {
  it("顶部「N 个成员」加「加成员」，按状态分组且组头带数量", () => {
    render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("4 个成员")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /加成员/ })).toBeInTheDocument();
    expect(groupOrder()).toEqual(["awaiting-decision", "working", "has-result", "idle"]);
    expect(screen.getByRole("button", { name: /等你决定\s*1/ })).toBeInTheDocument();
  });

  it("每一行：一句话、局部标签、有结果加粗", () => {
    render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("做登录页")).toBeInTheDocument();
    expect(screen.getByText("✓ 写用例")).toBeInTheDocument();
    expect(screen.getByText("等你批准一个操作")).toBeInTheDocument();
    expect(screen.getByText("只在这个 Space")).toBeInTheDocument();
    expect(screen.getByText("测试")).toHaveClass("font-semibold");
    expect(screen.getByText("前端")).not.toHaveClass("font-semibold");
    expect(document.querySelector("[data-row='be'] [data-agent-avatar]")).toHaveAttribute("data-awaiting", "1");
    expect(document.querySelector("[data-row='fe'] [data-agent-avatar]")).toHaveAttribute("data-working", "1");
  });

  it("组头可折叠", async () => {
    const user = userEvent.setup();
    render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    const head = screen.getByRole("button", { name: /运行中\s*1/ });
    expect(head).toHaveAttribute("aria-expanded", "true");
    await user.click(head);
    expect(head).toHaveAttribute("aria-expanded", "false");
  });

  it("重复点状态时只展开并定位对应组，高亮跟着最新一次点击并自动消退", () => {
    vi.useFakeTimers();
    try {
      render(<>
        <StatusPills spaceId={SPACE_ID} currentTab={COORD_TAB} awaitingCount={0} trayOpen={false} onToggleTray={vi.fn()} />
        <MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />
      </>);
      const working = screen.getByRole("button", { name: /^运行中\s*1$/ });
      const result = screen.getByRole("button", { name: /^有结果\s*1$/ });
      const scroll = vi.spyOn(working, "scrollIntoView").mockImplementation(() => {
        expect(working).toHaveAttribute("aria-expanded", "true");
      });
      fireEvent.click(working);
      fireEvent.click(result);
      fireEvent.click(screen.getByRole("button", { name: "1 运行中" }));
      expect(working).toHaveAttribute("aria-expanded", "true");
      expect(result).toHaveAttribute("aria-expanded", "false");
      expect(working).toHaveClass("bg-info-soft");
      act(() => vi.advanceTimersByTime(1000));
      fireEvent.click(screen.getByText("1 运行中"));
      expect(scroll).toHaveBeenCalledTimes(2);
      act(() => vi.advanceTimersByTime(1000));
      expect(working).toHaveClass("bg-info-soft");
      fireEvent.click(screen.getByText("1 有结果"));
      expect(working).not.toHaveClass("bg-info-soft");
      expect(result).toHaveAttribute("aria-expanded", "true");
      expect(result).toHaveClass("bg-info-soft");
      act(() => vi.advanceTimersByTime(1800));
      expect(result).not.toHaveClass("bg-info-soft");
    } finally {
      vi.useRealTimers();
    }
  });

  it("浮层里设置成员保留面板，点成员行看会话收起面板", async () => {
    const user = userEvent.setup();
    render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} compact />);
    const row = document.querySelector<HTMLElement>("[data-row='fe']")!;
    await user.click(within(row).getByRole("button", { name: "设置" }));
    expect(viewStore.getState().panelOpen).toBe(true);
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).activeTab).toBe(COORD_TAB);
    cleanup();
    render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} compact />);
    await user.click(screen.getByText("前端"));
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).activeTab).toBe("fe");
    expect(viewStore.getState().panelOpen).toBe(false);
  });

  it("点行打开它的标签；键盘回车也行", async () => {
    const user = userEvent.setup();
    render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    await user.click(screen.getByText("前端"));
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).activeTab).toBe("fe");
    document.querySelector<HTMLElement>("[data-row='be']")?.focus();
    await user.keyboard("{Enter}");
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).activeTab).toBe("be");
    expect(viewStore.getState().panelOpen).toBe(true);
  });

  it("悬停的齿轮和 × 分别开设置、移出，不触发打开标签", async () => {
    const user = userEvent.setup();
    render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    const row = document.querySelector("[data-row='fe']") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "设置" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("设置 前端");
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).activeTab).toBe(COORD_TAB);
    cleanup();
    render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    await user.click(within(document.querySelector("[data-row='qa']") as HTMLElement).getByRole("button", { name: "移出" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("移出 测试");
  });

  it("加成员开弹窗，并把现有成员 id 交给它", async () => {
    render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /加成员/ }));
    expect(screen.getByRole("dialog")).toHaveTextContent("加成员弹窗 fe,be,qa,loc");
  });

  it("空：规范原文", () => {
    h.model = makeModel({ detail: makeDetail([]) });
    render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("这个 Space 还没有成员。从名册里加，或者让协调 Agent 去拉。")).toBeInTheDocument();
    expect(screen.getByText("0 个成员")).toBeInTheDocument();
  });

  it("加载中和读取失败", () => {
    h.model = makeModel({ phase: "loading", detail: null });
    const view = render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("加载中…")).toBeInTheDocument();
    h.model = makeModel({ phase: "error", message: "没连上", detail: null });
    view.rerender(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText(/读取失败：没连上/)).toBeInTheDocument();
  });

  it("已归档：没有加成员、没有设置和移出，成员都在「停住」组", () => {
    const halted = members.map((member) => ({ ...member, status: "halted" as const }));
    h.model = makeModel({ detail: makeDetail(halted, "archived"), board });
    render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(groupOrder()).toEqual(["halted"]);
    expect(screen.queryByRole("button", { name: /加成员/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "设置" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "移出" })).not.toBeInTheDocument();
    expect(screen.getAllByText("停住了，取回后恢复")).toHaveLength(4);
  });

  it("一个成员状态变了，只有它那一行重渲染", () => {
    const view = render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    h.renders.clear();
    // 和后端的 applyMemberStatus 一样：只给变了的成员换对象，其余沿用原来的引用。
    const next = members.map((member) => (member.agentId === "fe" ? { ...member, status: "idle" as const } : member));
    h.model = makeModel({ detail: makeDetail(next), board });
    view.rerender(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(h.renders.get("fe")).toBeGreaterThan(0);
    expect(h.renders.get("be") ?? 0).toBe(0);
    expect(h.renders.get("qa") ?? 0).toBe(0);
    expect(h.renders.get("loc") ?? 0).toBe(0);
  });
});
