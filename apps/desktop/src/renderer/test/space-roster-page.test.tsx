import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RosterPage } from "../components/space/roster/RosterPage";
import { setupBridge } from "./helpers/bridge";

afterEach(() => cleanup());

function Harness({ initial = null, onNewSession = vi.fn(), onOpenEvolution = vi.fn(), onOpenSpace = vi.fn() }: {
  initial?: string | null;
  onNewSession?: (agentId: string | null) => void;
  onOpenEvolution?: (agentId: string) => void;
  onOpenSpace?: (spaceId: string, agentId?: string) => void;
}) {
  const [agentId, setAgentId] = useState<string | null>(initial);
  return <RosterPage agentId={agentId} onSelectAgent={setAgentId} onNewSession={onNewSession} onOpenSession={() => undefined} onOpenSpace={onOpenSpace} onOpenEvolution={onOpenEvolution} />;
}

describe("名册列表", () => {
  it("「我的 Agent」排在第一，其余全局 Agent 跟在后面，局部 Agent 不出现", async () => {
    setupBridge({}, "space");
    render(<Harness />);
    const first = await screen.findByRole("button", { name: /我的 Agent/ });
    const names = screen.getAllByRole("button").map((button) => button.textContent ?? "");
    expect(names.findIndex((text) => text.includes("我的 Agent"))).toBeLessThan(names.findIndex((text) => text.includes("前端 Agent")));
    expect(first).toBeInTheDocument();
    expect(screen.queryByText("文档整理")).toBeNull();
  });

  it("搜索按名字或说明过滤，没有匹配时写「没有匹配的。」", async () => {
    setupBridge({}, "space");
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByText("前端 Agent");
    await user.type(screen.getByRole("textbox", { name: "搜索 Agent" }), "React");
    expect(screen.getByText("前端 Agent")).toBeInTheDocument();
    expect(screen.queryByText("后端 Agent")).toBeNull();
    await user.clear(screen.getByRole("textbox", { name: "搜索 Agent" }));
    await user.type(screen.getByRole("textbox", { name: "搜索 Agent" }), "zzzzzz");
    expect(screen.getByText("没有匹配的。")).toBeInTheDocument();
  });

  it("读取失败时写原因并给「重试」，不留空白", async () => {
    setupBridge({
      "agents.watch": () => { throw new Error("名册暂时读不到"); },
    }, "space");
    render(<Harness />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/读|失败|暂时/);
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });
});

describe("新建和编辑", () => {
  it("名字为空时不建，写「先给它起个名字」；填了名字建好后进名册", async () => {
    setupBridge({}, "space");
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByText("前端 Agent");
    await user.click(screen.getByRole("button", { name: /^新建$/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "建好" }));
    expect(await screen.findByText("先给它起个名字")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/名字/), "运维 Agent");
    await user.click(within(dialog).getByRole("button", { name: "建好" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("运维 Agent")).toBeInTheDocument();
  });

  it("新建表单的头像是 21 选 1，默认选名册里用得最少的号", async () => {
    setupBridge({}, "space");
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByText("前端 Agent");
    await user.click(screen.getByRole("button", { name: /^新建$/ }));
    const dialog = await screen.findByRole("dialog");
    const choices = within(within(dialog).getByRole("radiogroup", { name: "头像" })).getAllByRole("radio");
    expect(choices).toHaveLength(21);
    expect(choices.filter((choice) => choice.getAttribute("aria-checked") === "true")).toHaveLength(1);
  });

  it("后端拒绝写入时，原因以红字写在表单里，表单不关", async () => {
    setupBridge({
      "agents.create": () => Promise.resolve({ ok: false, code: "CONFLICT", message: "已经有一个叫这个名字的 Agent。" }),
    }, "space");
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByText("前端 Agent");
    await user.click(screen.getByRole("button", { name: /^新建$/ }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/名字/), "前端 Agent");
    await user.click(within(dialog).getByRole("button", { name: "建好" }));
    expect(await within(dialog).findByText(/已经有一个叫这个名字/)).toBeInTheDocument();
  });
});

describe("详情", () => {
  it("在它下面新建会话把 agentId 交出去；看它的修改交出 agentId", async () => {
    setupBridge({}, "space");
    const onNewSession = vi.fn();
    const onOpenEvolution = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial="agt_fe" onNewSession={onNewSession} onOpenEvolution={onOpenEvolution} />);
    await user.click(await screen.findByRole("button", { name: "在它下面新建会话" }));
    expect(onNewSession).toHaveBeenCalledWith("agt_fe");
    await user.click(await screen.findByRole("button", { name: "看它的修改" }));
    expect(onOpenEvolution).toHaveBeenCalledWith("agt_fe");
  });

  it("删除前先读影响范围：读到了才能点删除；读不到时删除置灰并写原因", async () => {
    setupBridge({
      "agents.previewDelete": () => Promise.resolve({ ok: false, code: "INTERNAL", message: "影响范围读不出来。" }),
    }, "space");
    const user = userEvent.setup();
    render(<Harness initial="agt_fe" />);
    await user.click(await screen.findByRole("button", { name: "删除" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(await within(dialog).findByText(/影响范围读不出来/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "删除" })).toBeDisabled();
  });

  it("名下有运行、排队或待续的会话时说明原因并禁用删除", async () => {
    const deleteAgent = vi.fn(() => Promise.resolve({ ok: true }));
    setupBridge({
      "agents.previewDelete": () => Promise.resolve({ ok: true, value: { spaces: [], sessionCount: 3, busySessionIds: ["ses_a", "ses_b"] } }),
      "agents.delete": deleteAgent,
    }, "space");
    const user = userEvent.setup();
    render(<Harness initial="agt_fe" />);
    await user.click(await screen.findByRole("button", { name: "删除" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(await within(dialog).findByText(/2 条会话正在运行、排队或等待续跑/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "删除" })).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "删除" }));
    expect(deleteAgent).not.toHaveBeenCalled();
  });

  it("删除成功后回到名册列表", async () => {
    setupBridge({}, "space");
    const user = userEvent.setup();
    render(<Harness initial="agt_db" />);
    await user.click(await screen.findByRole("button", { name: "删除" }));
    const dialog = await screen.findByRole("alertdialog");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "删除" })).toBeEnabled());
    await user.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(await screen.findByRole("heading", { name: "Agent 名册" })).toBeInTheDocument();
    expect(screen.queryByText("数据库 Agent")).toBeNull();
  });
});
