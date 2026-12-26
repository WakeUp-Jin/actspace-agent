import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AgentRecord, SpaceDetail, SpaceMemberView } from "@actspace/shared";
import { NewSpaceDialog, nextSpaceAvatar } from "../components/space/dialogs/NewSpaceDialog";
import { ArchiveSpaceDialog, ARCHIVE_IDLE_TEXT, archiveRunningText } from "../components/space/dialogs/ArchiveSpaceDialog";
import { DeleteSpaceDialog } from "../components/space/dialogs/DeleteSpaceDialog";
import { AddMemberDialog } from "../components/space/dialogs/AddMemberDialog";
import { RemoveMemberDialog, removeMemberCopy } from "../components/space/dialogs/RemoveMemberDialog";
import { restoreSpaceWithToast } from "../components/space/dialogs/restore-space";
import { resetSpaceStores } from "../components/space/model/space-store-registry";
import { viewActions, viewStore } from "../components/space/model/view-store";
import { clearSpaceToast, SpaceToastHost } from "../components/space/toast/space-toast";
import { SpaceNavContext, type SpaceNav } from "../components/space/nav/space-nav-context";
import { setupBridge } from "./helpers/bridge";

/** Radix 打开弹窗时把弹窗外的内容标成 aria-hidden，toast 只能按 aria-live 找。 */
const toastBox = () => document.querySelector<HTMLElement>("[aria-live='polite']");

const ok = <T,>(value: T) => ({ ok: true as const, value });
const fail = (code: string, message: string) => ({ ok: false as const, code, message });

const agent = (id: string, name: string, extra: Partial<AgentRecord> = {}): AgentRecord => ({
  schemaVersion: 1, id, name, description: `${name}的说明`, avatar: 1, model: null, scope: "global", origin: "user", createdAt: "2026-12-01T00:00:00.000Z", ...extra,
});
const ROSTER = [agent("agt_a", "后端"), agent("agt_b", "前端")];

const member = (agentId: string, name: string, status: SpaceMemberView["status"], local = false): SpaceMemberView => ({
  agentId, name, status, local, description: "", avatar: 2, sessionId: `ses_${agentId}`, addedBy: "user", location: "space", joinedAt: "2026-12-01T00:00:00.000Z",
} as unknown as SpaceMemberView);

const detail = (members: SpaceMemberView[]): SpaceDetail => ({
  space: { schemaVersion: 1, id: "spc_1", name: "官网改版", avatar: 1, instructions: "", coordinator: { sessionId: "ses_c", model: null }, members: [], state: "active", createdAt: "2026-12-01T00:00:00.000Z" },
  coordinator: { sessionId: "ses_c", model: null, status: "idle" },
  members,
} as unknown as SpaceDetail);

const rosterStubs = (agents: AgentRecord[] = ROSTER) => ({ "agents.watch": () => ok(agents), "spaces.watchList": () => ok([]) });

beforeEach(() => { resetSpaceStores(); });
afterEach(() => { cleanup(); clearSpaceToast(); viewActions.forgetSpace("spc_1"); vi.restoreAllMocks(); });

describe("nextSpaceAvatar", () => {
  it("在 1..6 里按已有 Space 数循环", () => {
    expect([0, 1, 5, 6, 7, 13].map(nextSpaceAvatar)).toEqual([1, 2, 6, 1, 2, 2]);
  });
});

describe("NewSpaceDialog", () => {
  it("名字为空时「建好并进入」置灰；填了名字、选了成员后提交，不选工作目录就不带 workDir，toast 并通知 onCreated", async () => {
    const create = vi.fn(() => ok(detail([])));
    setupBridge({ ...rosterStubs(), "spaces.create": create });
    const onCreated = vi.fn();
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(<><NewSpaceDialog open onOpenChange={onOpenChange} onCreated={onCreated} /><SpaceToastHost /></>);

    const submit = screen.getByRole("button", { name: "建好并进入" });
    expect(submit).toBeDisabled();
    await user.type(screen.getByRole("textbox", { name: /名字/ }), "  官网改版 ");
    expect(submit).toBeEnabled();
    expect(screen.getByRole("button", { name: "工作目录" })).toHaveTextContent("默认工作区");
    // 指令不在这里写：建好后让协调 Agent 记，或在右栏「指令」里写。
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    await user.click(await screen.findByRole("button", { name: "前端" }));
    await user.click(submit);

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("spc_1"));
    expect(create).toHaveBeenCalledWith({ name: "官网改版", avatar: 1, memberAgentIds: ["agt_b"] });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(toastBox()).toHaveTextContent("建好了「官网改版」");
  });

  it("选了文件夹就带上它的绝对路径；失败时红字写原因，弹窗不关", async () => {
    const create = vi.fn(() => fail("CONFLICT", "已经有一个同名的 Space。"));
    setupBridge({ ...rosterStubs([]), "spaces.create": create });
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(<NewSpaceDialog open onOpenChange={onOpenChange} onCreated={vi.fn()} />);

    expect(await screen.findByText("名册里还没有 Agent，可以先不选。")).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: /名字/ }), "A");
    await user.click(screen.getByRole("button", { name: "工作目录" }));
    await user.click(await screen.findByRole("menuitemradio", { name: /site/ }));
    await user.click(screen.getByRole("button", { name: "建好并进入" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("已经有一个同名的 Space。");
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ workDir: "/Users/mock/code/site" }));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("名册读取失败时在成员区写原因", async () => {
    setupBridge({ "agents.watch": () => fail("UNAVAILABLE", "后端还没起来。"), "spaces.watchList": () => ok([]) });
    render(<NewSpaceDialog open onOpenChange={vi.fn()} onCreated={vi.fn()} />);
    expect(await screen.findByText(/读取失败：/)).toBeInTheDocument();
  });
});

describe("ArchiveSpaceDialog", () => {
  it("没有人在跑：写「放进『设置 › 归档』」那句，没有 Agent 列表", async () => {
    setupBridge({ "spaces.previewArchive": () => ok({ runningMembers: 0 }), "spaces.observe": () => ok(detail([])) });
    render(<ArchiveSpaceDialog open onOpenChange={vi.fn()} spaceId="spc_1" spaceName="官网改版" />);
    expect(screen.getByRole("button", { name: "归档" })).toBeDisabled();
    expect(await screen.findByText(ARCHIVE_IDLE_TEXT)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "归档" })).toBeEnabled();
    expect(screen.queryByRole("list", { name: "会停下的 Agent" })).not.toBeInTheDocument();
  });

  it("有人在跑或等你决定：写数量并列出这些 Agent 和状态名，确认后归档并 toast", async () => {
    const archive = vi.fn(() => ok({}));
    setupBridge({
      "spaces.previewArchive": () => ok({ runningMembers: 2 }),
      "spaces.observe": () => ok(detail([member("agt_a", "后端", "working"), member("agt_b", "前端", "awaiting-decision"), member("agt_c", "设计", "idle")])),
      "spaces.archive": archive,
    });
    const onOpenChange = vi.fn();
    const nav: SpaceNav = { openSpace: vi.fn(), openRoster: vi.fn(), openNewSpace: vi.fn(), openChannelSettings: vi.fn(), openHostSettings: vi.fn() };
    const user = userEvent.setup();
    render(
      <SpaceNavContext.Provider value={nav}>
        <ArchiveSpaceDialog open onOpenChange={onOpenChange} spaceId="spc_1" spaceName="官网改版" />
        <SpaceToastHost />
      </SpaceNavContext.Provider>,
    );
    expect(await screen.findByText(archiveRunningText(2))).toBeInTheDocument();
    const list = await screen.findByRole("list", { name: "会停下的 Agent" });
    expect(list).toHaveTextContent("后端");
    expect(list).toHaveTextContent("运行中");
    expect(list).toHaveTextContent("前端");
    expect(list).toHaveTextContent("等你决定");
    expect(list).not.toHaveTextContent("设计");

    await user.click(screen.getByRole("button", { name: "归档" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(archive).toHaveBeenCalledWith("spc_1");
    expect(toastBox()).toHaveTextContent("已归档「官网改版」，在「设置 › 归档」里");
    // 已归档的 Space 不在左栏：离开它，没有别的没归档的 Space 就去名册。
    expect(nav.openRoster).toHaveBeenCalledTimes(1);
  });

  it("预览读取失败：写原因，仍可取消，不能归档", async () => {
    setupBridge({ "spaces.previewArchive": () => fail("UNAVAILABLE", "读不到预览。") });
    render(<ArchiveSpaceDialog open onOpenChange={vi.fn()} spaceId="spc_1" spaceName="官网改版" />);
    expect(await screen.findByText(/读取失败：读不到预览。/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "归档" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeEnabled();
  });
});

describe("DeleteSpaceDialog", () => {
  it("列出局部 Agent（不再写库文件数），红底「删除」", async () => {
    const del = vi.fn(() => ok(undefined));
    setupBridge({
      "spaces.previewDelete": () => ok({ runningMembers: 0, localAgents: [{ id: "agt_l", name: "环境巡检" }] }),
      "spaces.observe": () => ok(detail([member("agt_l", "环境巡检", "idle", true)])),
      "spaces.delete": del,
    });
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(<><DeleteSpaceDialog open onOpenChange={onOpenChange} spaceId="spc_1" spaceName="官网改版" /><SpaceToastHost /></>);
    expect(await screen.findByText("删除后找不回来。下面这些会一起消失：")).toBeInTheDocument();
    expect(screen.getByText("环境巡检")).toBeInTheDocument();
    expect(screen.getByText("只在这个 Space")).toBeInTheDocument();
    expect(screen.queryByText(/库里的文件/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith("spc_1"));
    await waitFor(() => expect(toastBox()).toHaveTextContent("已删除「官网改版」"));
  });
});

describe("DeleteSpaceDialog 没有局部 Agent", () => {
  it("只写「删除后找不回来。」，不留空列表", async () => {
    setupBridge({
      "spaces.previewDelete": () => ok({ runningMembers: 0, localAgents: [] }),
      "spaces.observe": () => ok(detail([])),
    });
    render(<DeleteSpaceDialog open onOpenChange={vi.fn()} spaceId="spc_1" spaceName="官网改版" />);
    expect(await screen.findByText("删除后找不回来。")).toBeInTheDocument();
    expect(screen.queryByText(/下面这些会一起消失/)).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "会一起消失的东西" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "删除" })).toBeEnabled();
  });
});

describe("AddMemberDialog", () => {
  it("名册里的人都列出来，已经在 Space 的灰着并标「已在这个 Space」；没选时「加进来」置灰", async () => {
    setupBridge(rosterStubs());
    const { unmount } = render(<AddMemberDialog open onOpenChange={vi.fn()} spaceId="spc_1" memberAgentIds={["agt_a"]} />);
    expect(await screen.findByRole("button", { name: /前端/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /前端/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /后端/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /后端/ })).toHaveTextContent("已在这个 Space");
    expect(screen.getByRole("button", { name: /前端/ })).not.toHaveTextContent("已在这个 Space");
    expect(screen.getByRole("button", { name: "加进来" })).toBeDisabled();
    unmount();
    render(<AddMemberDialog open onOpenChange={vi.fn()} spaceId="spc_1" memberAgentIds={["agt_a", "agt_b"]} />);
    expect(await screen.findByRole("button", { name: /前端/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "加进来" })).toBeDisabled();
  });

  it("部分失败：成功的 toast 数量，失败的红字写原因，弹窗不关，重试时不重复加成功的", async () => {
    const addMember = vi.fn(({ agentId }: { agentId: string }) => (agentId === "agt_b" ? fail("CONFLICT", "它已经在别的 Space 工作了。") : ok({ member: {}, agent: {}, created: false })));
    setupBridge({ ...rosterStubs(), "spaces.addMember": addMember });
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(<><AddMemberDialog open onOpenChange={onOpenChange} spaceId="spc_1" memberAgentIds={[]} /><SpaceToastHost /></>);
    await user.click(await screen.findByRole("button", { name: /后端/ }));
    await user.click(screen.getByRole("button", { name: /前端/ }));
    await user.click(screen.getByRole("button", { name: "加进来" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("「前端」没加进来：它已经在别的 Space 工作了。");
    expect(toastBox()).toHaveTextContent("加了 1 个成员");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByRole("button", { name: /后端/ })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "加进来" }));
    await waitFor(() => expect(addMember).toHaveBeenCalledTimes(3));
    expect(addMember.mock.calls.filter(([input]) => input.agentId === "agt_a")).toHaveLength(1);
  });
});

describe("RemoveMemberDialog", () => {
  it("两种文案：局部 Agent 是删除，全局 Agent 是移出", () => {
    expect(removeMemberCopy({ name: "环境巡检", local: true })).toEqual({
      title: "删除「环境巡检」", body: "它只在这个 Space 里，移出就等于删除，它的工作记录也没了。", confirm: "删除",
    });
    expect(removeMemberCopy({ name: "后端", local: false })).toEqual({
      title: "把「后端」移出", body: "它还在名册里。它在这个 Space 的工作记录会留着，只能看，不能再对话。", confirm: "移出",
    });
  });

  it("全局 Agent 移出：调用后端并关掉它的标签", async () => {
    const remove = vi.fn(() => ok(undefined));
    setupBridge({ "spaces.removeMember": remove });
    viewActions.ensureTabOpen("spc_1", "agt_a");
    expect(viewStore.getState().spaces.spc_1?.openTabs).toContain("agt_a");
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(<RemoveMemberDialog open onOpenChange={onOpenChange} spaceId="spc_1" member={member("agt_a", "后端", "idle")} />);
    expect(screen.getByRole("heading", { name: "把「后端」移出" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "移出" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(remove).toHaveBeenCalledWith({ spaceId: "spc_1", agentId: "agt_a" });
    expect(viewStore.getState().spaces.spc_1?.openTabs ?? []).not.toContain("agt_a");
  });

  it("写入失败：红字写原因，弹窗不关", async () => {
    setupBridge({ "spaces.removeMember": () => fail("ARCHIVED", "这个 Space 已归档，只读。") });
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(<RemoveMemberDialog open onOpenChange={onOpenChange} spaceId="spc_1" member={member("agt_l", "环境巡检", "idle", true)} />);
    await user.click(screen.getByRole("button", { name: "删除" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("这个 Space 已归档，只读。");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});

describe("restoreSpaceWithToast", () => {
  it("成功 toast「已取回」，失败 toast 后端原因", async () => {
    setupBridge({ "spaces.restore": () => ok({}) });
    render(<SpaceToastHost />);
    await act(() => restoreSpaceWithToast("spc_1", "官网改版"));
    await waitFor(() => expect(toastBox()).toHaveTextContent("已取回「官网改版」"));
    setupBridge({ "spaces.restore": () => fail("NOT_FOUND", "没有这个 Space。") });
    await act(() => restoreSpaceWithToast("spc_1", "官网改版"));
    await waitFor(() => expect(toastBox()).toHaveTextContent("没有这个 Space。"));
  });
});
