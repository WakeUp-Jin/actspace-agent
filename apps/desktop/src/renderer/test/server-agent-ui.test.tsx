import { serverAgentId } from "@actspace/shared";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceModel } from "../components/space/model/space-store";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { viewStore } from "../components/space/model/view-store";
import { AddMemberDialog } from "../components/space/dialogs/AddMemberDialog";
import { MembersPanel } from "../components/space/panel/MembersPanel";
import { NewSessionAgentChip } from "../components/space/roster/NewSessionAgentPicker";
import { RosterPage } from "../components/space/roster/RosterPage";
import { serverPlaceText } from "../components/space/roster/server-agent";
import { MembersSection } from "../components/space/settings/MembersSection";
import { draftAgentStore } from "../session/draft-agent-store";
import { RunLocationMenu } from "../components/composer/RunLocationMenu";
import { capabilitiesOf } from "../target/run-target";
import { setupBridge } from "./helpers/bridge";
import { SPACE_ID, makeDetail, makeMember, makeModel } from "./space-panel-fixtures";

// 服务器 Agent 在各处的样子（界面规范第 23 节）：数据来自 `?mock=space` 的 EV2（配了模型）和 EV（手，12 个工具）。
const h = vi.hoisted(() => ({ model: null as unknown as SpaceModel }));
vi.mock("../components/space/model/space-store-registry", async (importOriginal) => {
  const original = await importOriginal<typeof import("../components/space/model/space-store-registry")>();
  return { ...original, useSpaceModel: (spaceId: string) => {
      const real = original.useSpaceModel(spaceId);
      return h.model && spaceId === SPACE_ID ? h.model : real;
    },
  };
});

const RELEASE = "spc_release";

afterEach(() => { cleanup(); draftAgentStore.set(null); });

function Roster({ initial = null }: { initial?: string | null }) {
  const [agentId, setAgentId] = useState<string | null>(initial);
  return <RosterPage agentId={agentId} onSelectAgent={setAgentId} onNewSession={() => undefined} onOpenSession={() => undefined} onOpenSpace={() => undefined} onOpenEvolution={() => undefined} />;
}

describe("名册", () => {
  it("卡片：EV2 有「服务器」胶囊和模型名，EV 的模型位写「手」", async () => {
    setupBridge({}, "space");
    render(<Roster />);
    const ev2 = await screen.findByRole("button", { name: /EV2/ });
    expect(ev2).toHaveTextContent("服务器");
    await waitFor(() => expect(ev2).toHaveTextContent("deepseek-chat"));
    const ev = screen.getByRole("button", { name: /^EV(?!2)/ });
    expect(ev).toHaveTextContent("服务器");
    await waitFor(() => expect(ev).toHaveTextContent("手"));
    expect(ev).not.toHaveTextContent("deepseek-chat");
  });

  it("详情：没有「编辑」「删除」；EV 的「在它下面新建会话」是禁用的，EV2 的可点", async () => {
    setupBridge({}, "space");
    const { unmount } = render(<Roster initial={serverAgentId("ev")} />);
    const create = await screen.findByRole("button", { name: "在它下面新建会话" });
    expect(screen.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "删除" })).not.toBeInTheDocument();
    await waitFor(() => expect(create).toBeDisabled());
    unmount();
    render(<Roster initial={serverAgentId("ev2")} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "在它下面新建会话" })).toBeEnabled());
  });
});

describe("加成员弹窗", () => {
  it("EV 行有「手」，EV2 行没有", async () => {
    setupBridge({}, "space");
    render(<AddMemberDialog open onOpenChange={vi.fn()} spaceId="spc_site" memberAgentIds={[]} />);
    const ev = await screen.findByRole("button", { name: /^EV(?!2)/ });
    expect(within(ev).getByText("手")).toBeInTheDocument();
    expect(within(screen.getByRole("button", { name: /^EV2/ })).queryByText("手")).not.toBeInTheDocument();
  });
});

describe("Space 设置 › 成员", () => {
  async function renderSection(setServerMode = vi.fn(async () => ({ ok: true as const, value: undefined }))) {
    const handle = setupBridge({ "spaces.setServerMode": setServerMode }, "space");
    const detail = await handle.bridge.spaces.get(RELEASE);
    if (!detail.ok || !detail.value) throw new Error("no detail");
    render(<MembersSection detail={detail.value} />);
    return setServerMode;
  }

  it("EV2 的开关能切，切后调了 setServerMode；EV 的开关禁用", async () => {
    const setServerMode = await renderSection();
    const user = userEvent.setup();
    const ev2 = await screen.findByRole("switch", { name: "EV2 当 Agent" });
    await waitFor(() => expect(ev2).toBeEnabled());
    expect(ev2).toBeChecked();
    await user.click(ev2);
    await waitFor(() => expect(setServerMode).toHaveBeenCalledWith({ spaceId: RELEASE, agentId: serverAgentId("ev2"), mode: "hand" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "EV 当 Agent" })).toBeDisabled());
  });
});

describe("成员面板", () => {
  beforeEach(() => viewStore.reset());

  function useMembers(mode: "agent" | "hand") {
    const members = [makeMember(serverAgentId("ev2"), { name: "EV2", location: "server", serverMode: mode, status: "idle" })];
    h.model = makeModel({ detail: makeDetail(members) });
  }

  it("EV2 说明「在 EV2 上」，切成手后变「手 · 12 个工具」", async () => {
    setupBridge({}, "space");
    useMembers("agent");
    const { unmount } = render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(await screen.findByText("在 EV2 上")).toBeInTheDocument();
    unmount();
    useMembers("hand");
    render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(await screen.findByText("手 · 12 个工具")).toBeInTheDocument();
  });

  it("服务器名读不到时退回「在服务器上」", () => {
    expect(serverPlaceText({ hostName: "EV" })).toBe("在 EV 上");
    expect(serverPlaceText({ hostName: "  " })).toBe("在服务器上");
    expect(serverPlaceText({ hostName: null })).toBe("在服务器上");
  });

  it("连不上时说明「连不上」", async () => {
    const handle = setupBridge({}, "space");
    handle.db.hosts = handle.db.hosts.map((host) => (host.hostId === "ev2" ? { ...host, state: "offline" as const } : host));
    useMembers("agent");
    render(<MembersPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(await screen.findByText("连不上")).toBeInTheDocument();
  });
});

describe("新建会话", () => {
  it("选择器列 EV2，不列 EV", async () => {
    setupBridge({}, "space");
    const user = userEvent.setup();
    render(<NewSessionAgentChip />);
    await user.click(screen.getByRole("button", { name: "选择和谁开始" }));
    expect(await screen.findByRole("menuitemradio", { name: /^EV2/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitemradio", { name: /^EV(?!2)/ })).not.toBeInTheDocument();
  });

  it("「运行位置」菜单里没有「远端机器」", async () => {
    const target = { kind: "local" as const, branch: "main" };
    render(
      <RunLocationMenu open onOpenChange={vi.fn()} target={target} runLocation="this_mac" newWorktree={capabilitiesOf(target, { gitStatus: "ready" }).newWorktree} branch="main" onSelectLocal={vi.fn()} onSelectWorktree={vi.fn()}>
        <button type="button">选择运行位置</button>
      </RunLocationMenu>,
    );
    expect(await screen.findByRole("menuitemradio", { name: "本机" })).toBeInTheDocument();
    expect(screen.queryByText(/远端机器/)).not.toBeInTheDocument();
  });
});
