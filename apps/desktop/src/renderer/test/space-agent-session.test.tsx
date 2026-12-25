import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AgentRecord } from "@actspace/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentRowMarker, AgentRowName, DELETED_AGENT_NAME } from "../components/sidebar/AgentRowMarker";
import { AgentSessionBanner, showsGrownBanner } from "../components/space/roster/AgentSessionBanner";
import { GrownAgentCard } from "../components/space/roster/GrownAgentCard";
import { NewSessionAgentChip, NewSessionHero, newSessionPlaceholder } from "../components/space/roster/NewSessionAgentPicker";
import { draftAgentStore } from "../session/draft-agent-store";
import { setupBridge } from "./helpers/bridge";

afterEach(() => {
  cleanup();
  draftAgentStore.set(null);
});

const localEvolved = (id: string, session: string): AgentRecord => ({
  schemaVersion: 1, id, name: "测试补全", description: "补缺失的测试。", avatar: 4, model: null,
  scope: { session }, origin: "evolved", createdAt: "2026-12-04T09:00:00.000Z",
});

describe("新建会话选 Agent", () => {
  it("默认是普通会话；通过运行目标行的菜单选 Agent 记进草稿，标题和说明跟着换，选普通会话写 null", async () => {
    setupBridge({}, "space");
    const user = userEvent.setup();
    const { container } = render(<><NewSessionHero /><NewSessionAgentChip /></>);
    // 普通会话：一句话，没有图标；标题是纯文字，只有运行目标行这一个选择器。
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("想做点什么？");
    expect(container.querySelector("[data-new-session-hero] svg, [data-new-session-hero] img")).toBeNull();
    expect(screen.getAllByRole("button", { name: /选择和谁开始/ })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "选择和谁开始" }));
    expect(await screen.findByRole("menuitemradio", { name: /普通会话/ })).toHaveAttribute("aria-checked", "true");
    await user.click(await screen.findByRole("menuitemradio", { name: /前端 Agent/ }));
    expect(draftAgentStore.get()).toBe("agt_fe");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("和 前端 Agent 开始");
    await user.click(screen.getByRole("button", { name: "选择和谁开始" }));
    expect(await screen.findByRole("menuitemradio", { name: /前端 Agent/ })).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("menuitemradio", { name: /普通会话/ }));
    expect(draftAgentStore.get()).toBeNull();
  });

  it("选中的 Agent 在这页开着时被删了，回到普通会话", async () => {
    setupBridge({}, "space");
    render(<NewSessionHero />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument());
    act(() => draftAgentStore.set("agt_te"));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("测试 Agent"));
    await act(async () => { await window.actspace.agents.delete("agt_te"); });
    await waitFor(() => expect(draftAgentStore.get()).toBeNull());
  });

  it("输入框占位：选了 Agent 写它的名字", () => {
    expect(newSessionPlaceholder(null)).not.toContain("undefined");
    expect(newSessionPlaceholder({ name: "前端 Agent" })).toContain("前端 Agent");
  });
});

describe("会话行的 Agent 标记", () => {
  it("名字写在标题后；已删除的 Agent 写「已删除的 Agent」", async () => {
    setupBridge({}, "space");
    render(<><AgentRowName agentId="agt_fe" className="n1" /><AgentRowName agentId="agt_gone" className="n2" /></>);
    expect(await screen.findByText("前端 Agent")).toBeInTheDocument();
    expect(await screen.findByText(DELETED_AGENT_NAME)).toBeInTheDocument();
  });

  it("头像占 marker 位：运行中带光环，已删除用灰头像", async () => {
    setupBridge({}, "space");
    const { container } = render(<><AgentRowMarker agentId="agt_fe" status="running" /><AgentRowMarker agentId="agt_gone" status="idle" /></>);
    await waitFor(() => expect(container.querySelectorAll("[data-agent-avatar]")).toHaveLength(2));
    expect(container.querySelector('[data-agent-avatar="agt_fe"] .space-avatar-ring')).not.toBeNull();
    expect(container.querySelector('[data-agent-avatar="agt_gone"] .space-avatar-ring')).toBeNull();
    expect(container.querySelector('[data-agent-avatar="agt_gone"] img')?.className).toContain("grayscale");
  });
});

describe("普通会话长出 Agent", () => {
  it("只给自进化长出来的 Agent 显示横幅", () => {
    expect(showsGrownBanner(localEvolved("a", "s1"), "s1")).toBe(true);
    expect(showsGrownBanner(localEvolved("a", "s1"), "s2")).toBe(false);
    expect(showsGrownBanner({ origin: "user", scope: "global" }, "s1")).toBe(false);
    expect(showsGrownBanner({ origin: "evolved", scope: "global" }, "s1")).toBe(true);
    expect(showsGrownBanner(null, "s1")).toBe(false);
  });

  it("局部 Agent 的横幅写明属于这条会话；「留下」起名后进名册、横幅变成「去名册」", async () => {
    const local = localEvolved("agt_grown", "s1");
    setupBridge({
      "agents.get": (agentId: string) => Promise.resolve({ ok: true, value: agentId === local.id ? local : null }),
      "agents.promote": ({ agentId, name }: { agentId: string; name?: string }) => Promise.resolve({ ok: true, value: { ...local, id: agentId, name: name ?? local.name, scope: "global" } }),
    }, "space");
    const user = userEvent.setup();
    const onOpenRoster = vi.fn();
    render(<AgentSessionBanner sessionId="s1" agentId={local.id} onOpenRoster={onOpenRoster} />);
    const banner = await screen.findByRole("region", { name: "这条会话的 Agent" });
    expect(banner).toHaveTextContent("只属于这条会话");
    await user.click(within(banner).getByRole("button", { name: /留下/ }));
    const dialog = await screen.findByRole("dialog");
    const input = within(dialog).getByLabelText(/名字/);
    await user.clear(input);
    expect(within(dialog).getByRole("button", { name: "留下" })).toBeDisabled();
    await user.type(input, "测试补全 Agent");
    await user.click(within(dialog).getByRole("button", { name: "留下" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "留下它" })).toBeNull(), { timeout: 4000 });
  });

  it("时间线卡：没有长出 Agent 时什么也不画", async () => {
    setupBridge({}, "space");
    const { container } = render(<GrownAgentCard sessionId="s-none" onOpenRoster={() => undefined} />);
    await act(async () => { await Promise.resolve(); });
    expect(container).toBeEmptyDOMElement();
  });

  it("长成的 Agent 被撤回或删除后，卡片和「留下」横幅一起消失", async () => {
    const local = localEvolved("agt_rolled_back", "s1");
    const bridge = setupBridge({ "agents.get": async () => ({ ok: true, value: null }) }, "space");
    render(<><AgentSessionBanner sessionId="s1" onOpenRoster={() => undefined} /><GrownAgentCard sessionId="s1" onOpenRoster={() => undefined} /></>);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText("这条会话长成了一个 Agent")).toBeNull();
    expect(screen.queryByRole("region", { name: "这条会话的 Agent" })).toBeNull();
    act(() => bridge.emit("agentsChanged", { type: "change", change: { type: "added", agent: local } }));
    expect(await screen.findByText("这条会话长成了一个 Agent")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "这条会话的 Agent" })).toHaveTextContent("只属于这条会话");
    act(() => bridge.emit("agentsChanged", { type: "change", change: { type: "removed", agentId: local.id } }));
    await waitFor(() => expect(screen.queryByText("这条会话长成了一个 Agent")).toBeNull());
    expect(screen.queryByRole("region", { name: "这条会话的 Agent" })).toBeNull();
    expect(screen.queryByRole("button", { name: /留下/ })).toBeNull();
  });
});
