import { act, cleanup, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComputerUseApplicationRequest, ComputerUseState } from "@actspace/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { useComputerUse } from "../components/composer/use-computer-use";
import type { ComputerUseBlock } from "../components/messages/ComputerUseLine";
import { ToolLogLine } from "../components/messages/ToolLogLine";
import { setupBridge } from "./helpers/bridge";
import { TestWorkbenchProviders } from "./helpers/workbench";

const application: ComputerUseApplicationRequest = {
  name: "备忘录", purpose: "在项目周报里添加核对标记。", windows: [], alreadyAllowed: false,
};
const windows = ["窗口 A", "窗口 B"];
const request = { sessionId: "s1", requestId: "r1" };

function pending({ sessionId = "s1", requestId = "r1", remote = false, harnessRun = false } = {}) {
  const message: ComputerUseBlock = {
    id: "c1", kind: "tool", toolName: "computer_use", status: "pending", approvalRequestId: requestId,
    createdAt: "now", title: "private title", content: "private content", approvalReason: "private reason",
  };
  return <TestWorkbenchProviders activeSession={{ sessionId }} runTarget={remote
    ? { runTarget: { kind: "remote", hostId: "host", hostName: "remote" } } : { runTarget: { kind: "local", harnessRun } }}>
    <ToolLogLine message={message} />
  </TestWorkbenchProviders>;
}

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("操控电脑 · 应用确认", () => {
  it.each([["允许这一次", "direct-once"], ["只指给我看", "guide"], ["拒绝", "deny"]] as const)(
    "answers %s for the pending action only, without a window or durable grant", async (label, decision) => {
      const decide = vi.fn(async () => ({ ok: true }));
      setupBridge({
        "computerUse.applicationRequest": async () => ({ ...application, alreadyAllowed: true, direct: { action: "click", canGuide: true } }),
        "computerUse.decideApplication": decide,
      });
      render(pending());
      const card = await screen.findByRole("article", { name: "等待确认" });
      expect(card).toHaveTextContent(/系统鼠标.*备忘录.*点击/);
      expect(card).toHaveTextContent(/切到.*仅.*这一次/);
      expect(card).not.toHaveTextContent(/始终允许|private|所有会话/);
      await userEvent.click(within(card).getByRole("button", { name: label }));
      expect(decide).toHaveBeenCalledExactlyOnceWith({ ...request, decision });
    },
  );

  it("offers no pointer guidance for keyboard access and rejects malformed combinations", async () => {
    const read = vi.fn().mockResolvedValueOnce({ ...application, alreadyAllowed: true, direct: { action: "type", canGuide: false } })
      .mockResolvedValueOnce({ ...application, alreadyAllowed: true, direct: { action: "type", canGuide: true } });
    setupBridge({ "computerUse.applicationRequest": read });
    const view = render(pending());
    expect(await screen.findByRole("article")).toHaveTextContent(/系统键盘.*备忘录.*输入/);
    expect(screen.queryByText("只指给我看")).toBeNull();
    view.rerender(pending({ requestId: "other" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("已失效");
    expect(screen.queryByText("允许这一次")).toBeNull();
  });

  it("shows only trusted details, discloses scope and sends a dedicated decision once", async () => {
    const read = vi.fn(async () => application);
    const decide = vi.fn(() => new Promise(() => {}));
    const submit = vi.fn();
    setupBridge({ "computerUse.applicationRequest": read, "computerUse.decideApplication": decide, "approvals.submit": submit });
    render(pending());
    const card = await screen.findByRole("article", { name: "等待确认" });
    expect(read).toHaveBeenCalledExactlyOnceWith(request);
    expect(card).toHaveTextContent("允许 Agent 操控「备忘录」吗？");
    expect(card).toHaveTextContent(application.purpose);
    expect(card).toHaveTextContent(/本机所有会话和工作区.*截图.*模型服务/);
    expect(card).not.toHaveTextContent(/private|本会话允许/);
    expect(screen.queryByRole("combobox")).toBeNull();
    const allow = within(card).getByRole("button", { name: "始终允许" });
    await userEvent.dblClick(allow);
    expect(allow).toBeDisabled();
    expect(within(card).getByRole("button", { name: "拒绝" })).toBeDisabled();
    expect(decide).toHaveBeenCalledExactlyOnceWith({ ...request, decision: "always" });
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([
    [false, "始终允许", "always", 1], [true, "继续", "choose", 0],
  ] as const)("requires a window and sends only its index (alreadyAllowed=%s)", async (alreadyAllowed, label, decision, index) => {
    const decide = vi.fn(async () => ({ ok: true }));
    const user = userEvent.setup();
    setupBridge({ "computerUse.applicationRequest": async () => ({ ...application, windows, alreadyAllowed }), "computerUse.decideApplication": decide });
    render(pending());
    const button = await screen.findByRole("button", { name: label });
    expect(button).toBeDisabled();
    if (alreadyAllowed) {
      expect(document.body.textContent).not.toMatch(/始终允许|允许 Agent|本机所有会话/);
      expect(screen.getByText(/哪个窗口/)).toBeVisible();
    }
    const picker = screen.getByRole("combobox", { name: "目标窗口" });
    await user.click(picker);
    await user.keyboard("{Escape}");
    expect(picker).toHaveFocus();
    expect(button).toBeDisabled();
    await user.click(picker);
    await user.click(await screen.findByRole("option", { name: windows[index] }));
    expect(button).toBeEnabled();
    await user.click(button);
    expect(decide).toHaveBeenCalledExactlyOnceWith({ ...request, decision, windowIndex: index });
    expect(document.body.textContent).not.toContain(windows[index]);
  });

  it("can refuse before picking a window without sending a title or a grant", async () => {
    const decide = vi.fn(async () => ({ ok: true }));
    setupBridge({ "computerUse.applicationRequest": async () => ({ ...application, windows }), "computerUse.decideApplication": decide });
    render(pending());
    await userEvent.click(await screen.findByRole("button", { name: "拒绝" }));
    expect(decide).toHaveBeenCalledExactlyOnceWith({ ...request, decision: "deny" });
  });

  it("rejects malformed requests without exposing titles, and accepts the last of 32", async () => {
    const titles = Array.from({ length: 33 }, (_, i) => `项目 ${i + 1}`);
    const read = vi.fn()
      .mockResolvedValueOnce({ ...application, windows: titles })
      .mockResolvedValueOnce({ ...application, windows: titles.slice(0, 1) })
      .mockResolvedValueOnce({ ...application, alreadyAllowed: true })
      .mockResolvedValueOnce({ ...application, windows: undefined })
      .mockResolvedValueOnce({ ...application, name: " " })
      .mockResolvedValueOnce({ ...application, windows: titles.slice(0, 32) });
    const decide = vi.fn(async () => ({ ok: true }));
    setupBridge({ "computerUse.applicationRequest": read, "computerUse.decideApplication": decide });
    const { rerender } = render(pending());
    for (const requestId of ["r2", "r3", "r4", "r5", "r6"]) {
      expect(await screen.findByRole("alert")).toHaveTextContent("失效");
      expect(screen.queryByRole("button")).toBeNull();
      expect(document.body.textContent).not.toContain("项目");
      rerender(pending({ requestId }));
    }
    await userEvent.click(await screen.findByRole("combobox"));
    await userEvent.click(await screen.findByRole("option", { name: "项目 32" }));
    await userEvent.click(screen.getByRole("button", { name: "始终允许" }));
    expect(decide).toHaveBeenCalledExactlyOnceWith({ sessionId: "s1", requestId: "r6", decision: "always", windowIndex: 31 });
  });

  it("never requests details for a remote target, harness run, absent session or absent request", async () => {
    const read = vi.fn(async () => application);
    setupBridge({ "computerUse.applicationRequest": read });
    const { rerender } = render(pending({ remote: true }));
    expect(await screen.findByRole("alert")).toHaveTextContent("本机");
    rerender(pending({ harnessRun: true }));
    rerender(pending({ sessionId: "" }));
    rerender(pending({ requestId: "" }));
    expect(screen.queryByRole("button")).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("forgets a previous window choice and discards late details on session and request changes", async () => {
    const user = userEvent.setup();
    let release!: (request: ComputerUseApplicationRequest) => void;
    const delayed = new Promise<ComputerUseApplicationRequest>(done => { release = done; });
    setupBridge({ "computerUse.applicationRequest": async ({ requestId }) => requestId === "r2" ? delayed : { ...application, windows } });
    const { rerender } = render(pending());
    await user.click(await screen.findByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: windows[0] }));
    expect(screen.getByRole("button", { name: "始终允许" })).toBeEnabled();
    rerender(pending({ sessionId: "s2" }));
    expect(await screen.findByRole("button", { name: "始终允许" })).toBeDisabled();
    rerender(pending({ sessionId: "s2", requestId: "r2" }));
    expect(screen.queryByRole("combobox")).toBeNull();
    rerender(pending({ sessionId: "s2", requestId: "r3" }));
    await act(async () => release({ ...application, name: "private app" }));
    expect(document.body.textContent).not.toMatch(/private/);
    expect(screen.getByRole("button", { name: "始终允许" })).toBeDisabled();
  });

  it("fails closed when unavailable and reloads after transport errors before allowing a retry", async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error("private path")).mockResolvedValueOnce(application).mockResolvedValue(null);
    const decide = vi.fn().mockRejectedValue(new Error("private title"));
    const submit = vi.fn();
    setupBridge({ "computerUse.applicationRequest": read, "computerUse.decideApplication": decide, "approvals.submit": submit });
    render(pending());
    await userEvent.click(await screen.findByRole("button", { name: "重试" }));
    await userEvent.click(await screen.findByRole("button", { name: "始终允许" }));
    expect(document.body.textContent).not.toMatch(/private/);
    await userEvent.click(await screen.findByRole("button", { name: "重试" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("失效");
    expect(screen.queryByRole("button")).toBeNull();
    expect(decide).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  });

  it("discovers a host binding after an idle snapshot and stops polling after release", async () => {
    vi.useFakeTimers();
    const read = vi.fn(async (): Promise<ComputerUseState> => ({ status: "idle" }));
    setupBridge({ "computerUse.getState": read }, "computer-use");
    const { result, rerender } = renderHook(running => useComputerUse(true, "s1", running), { initialProps: false });
    const advance = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await advance(0);
    await advance(5000);
    expect(read).toHaveBeenCalledTimes(1);
    rerender(true);
    await advance(999);
    expect(read).toHaveBeenCalledTimes(1);
    const initial = result.current.view;
    await advance(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.current.view).toBe(initial);
    read.mockResolvedValueOnce({ status: "active", mode: "background", title: "备忘录" });
    await advance(1000);
    expect(result.current.monitoring).toBe(true);
    rerender(false);
    await advance(1000);
    expect(result.current.monitoring).toBe(false);
    await advance(5000);
    expect(read).toHaveBeenCalledTimes(4);
  });
});

describe("操控电脑 · 模拟会话", () => {
  function scenario(approval: string) {
    const url = window.location.href;
    try {
      window.history.replaceState(null, "", `?mock=computer-use&approval=${approval}`);
      return setupBridge({}, "computer-use");
    } finally { window.history.replaceState(null, "", url); }
  }

  it("opens and binds on one explicit decision", async () => {
    const user = userEvent.setup();
    scenario("open");
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "始终允许并打开" }, { timeout: 10_000 }));
    expect(screen.queryByRole("button", { name: "始终允许" })).toBeNull();
    expect(await screen.findByRole("region", { name: "操控电脑" }, { timeout: 2600 })).toHaveTextContent(/独立.*操控中.*备忘录/);
  });

  it("restores the actual approval in App and lets the user pause, resume and stop the auto-bound target", async () => {
    const user = userEvent.setup();
    scenario("first");
    render(<App />);
    // 审批卡在 React.lazy 的 ComputerUseLine 里：这里等的还有整个 App 的第一次渲染和它的冷转译，CI 上会超过默认的 1 秒。
    await user.click(await screen.findByRole("button", { name: "始终允许" }, { timeout: 10_000 }));
    const strip = await screen.findByRole("region", { name: "操控电脑" }, { timeout: 2600 });
    expect(strip).toHaveTextContent(/独立.*操控中.*备忘录/);
    expect(screen.queryByRole("button", { name: "始终允许" })).toBeNull();
    await user.click(within(strip).getByRole("button", { name: "暂停" }));
    expect(strip).toHaveTextContent("已暂停");
    await user.click(within(strip).getByRole("button", { name: "继续" }));
    expect(strip).toHaveTextContent("等待观察");
    await user.click(within(strip).getByRole("button", { name: "停止操控电脑" }));
    expect(await screen.findByText("已停止操控。")).toBeVisible();
    expect(screen.queryByRole("region", { name: "操控电脑" })).toBeNull();
  });

  it("keeps multi-window titles local and rejects callbacks after a reset or stop", async () => {
    const { bridge, db } = scenario("multi");
    const [sessionId, [pending]] = [...db.pendingApprovals][0];
    const input = { sessionId, requestId: pending.requestId };
    expect(JSON.stringify(pending)).not.toContain("设计组");
    expect(await bridge.computerUse.applicationRequest(input)).toMatchObject({ windows: ["项目周报 · 设计组", "项目周报 · 开发组"] });
    await expect(bridge.computerUse.decideApplication({ ...input, decision: "always" })).rejects.toThrow();
    await expect(bridge.computerUse.decideApplication({ ...input, decision: "deny", windowIndex: 0 })).rejects.toThrow();
    await bridge.computerUse.resetApplications({});
    expect(await bridge.computerUse.applicationRequest(input)).toBeNull();
    await expect(bridge.computerUse.decideApplication({ ...input, decision: "always", windowIndex: 0 })).rejects.toThrow();
    await bridge.tasks.submit({ sessionId, submissionId: "again", userInput: "备忘录" });
    const [{ requestId }] = await bridge.approvals.listPending({ sessionId });
    await bridge.computerUse.stop({ sessionId });
    expect(await bridge.computerUse.applicationRequest({ sessionId, requestId })).toBeNull();
  });

  it("reuses a grant in another session, asks for another app and asks again after reset", async () => {
    const { bridge, db } = scenario("first");
    const [sessionId, [pending]] = [...db.pendingApprovals][0];
    await bridge.computerUse.decideApplication({ sessionId, requestId: pending.requestId, decision: "always" });
    await bridge.computerUse.stop({ sessionId });
    const other = { sessionId: [...db.sessions.keys()].find(id => id !== sessionId)! };
    await bridge.tasks.submit({ ...other, submissionId: "again", userInput: "备忘录" });
    expect(await bridge.computerUse.getState(other)).toMatchObject({ status: "active", title: "备忘录" });
    expect(await bridge.approvals.listPending()).toEqual([]);
    await bridge.computerUse.stop(other);
    await bridge.tasks.submit({ ...other, submissionId: "other", userInput: "日历" });
    const [{ requestId }] = await bridge.approvals.listPending(other);
    expect(await bridge.computerUse.applicationRequest({ ...other, requestId })).toMatchObject({ name: "日历", alreadyAllowed: false });
    await bridge.computerUse.decideApplication({ ...other, requestId, decision: "deny" });
    expect(await bridge.computerUse.getState(other)).toEqual({ status: "idle" });
    await bridge.computerUse.resetApplications({});
    await bridge.tasks.submit({ ...other, submissionId: "reset", userInput: "备忘录" });
    expect(await bridge.approvals.listPending(other)).toHaveLength(1);
  });

  it("ends live control on reset, and full access does not create a reusable grant", async () => {
    const { bridge, db } = scenario("auto");
    const session = { sessionId: [...db.tasks.keys()].find(id => db.tasks.get(id)?.runs.length)! };
    expect(await bridge.computerUse.getState(session)).toMatchObject({ status: "active" });
    await bridge.computerUse.resetApplications({});
    expect(await bridge.computerUse.getState(session)).toEqual({ status: "idle" });
    await bridge.sessions.setPermissionMode({ ...session, mode: "full-access" });
    await bridge.tasks.submit({ ...session, submissionId: "full", userInput: "备忘录" });
    expect(await bridge.computerUse.getState(session)).toMatchObject({ status: "active" });
    await bridge.computerUse.stop(session);
    await bridge.sessions.setPermissionMode({ ...session, mode: "default" });
    await bridge.tasks.submit({ ...session, submissionId: "default", userInput: "备忘录" });
    expect(await bridge.approvals.listPending(session)).toHaveLength(1);
  });
});

it("discloses persistent control before requesting an open and grant", async () => {
  const decide = vi.fn(async () => ({ ok: true }));
  setupBridge({ "computerUse.applicationRequest": async () => ({ ...application, needsOpen: true, openAndControl: true }), "computerUse.decideApplication": decide });
  render(pending());
  const open = await screen.findByRole("button", { name: "始终允许并打开" });
  expect(document.body.textContent).toMatch(/所有会话和工作区.*打开并操控.*重置授权/);
  await userEvent.click(open);
  expect(decide).toHaveBeenCalledExactlyOnceWith({ ...request, decision: "always" });
});

it("uses only the old Host's one-shot open for KuGou, even after a failed submission and reload", async () => {
  const details = { ...application, name: "酷狗音乐", needsOpen: true as const };
  const read = vi.fn().mockResolvedValueOnce({ ...details, openAndControl: true }).mockResolvedValue(details);
  const decide = vi.fn().mockRejectedValueOnce(new Error("Invalid application decision")).mockResolvedValue({ ok: true });
  setupBridge({ "computerUse.applicationRequest": read, "computerUse.decideApplication": decide });
  render(pending());
  await userEvent.click(await screen.findByRole("button", { name: "始终允许并打开" }));
  await userEvent.click(await screen.findByRole("button", { name: "重试" }));
  const open = await screen.findByRole("button", { name: "打开应用" });
  expect(document.body.textContent).toMatch(/酷狗音乐/);
  expect(document.body.textContent).not.toMatch(/始终允许|所有会话/);
  expect(decide).toHaveBeenCalledTimes(1);
  await userEvent.click(open);
  expect(decide.mock.calls).toEqual([[{ ...request, decision: "always" }], [{ ...request, decision: "open" }]]);
});

it("can continue a previously authorized single window after a legacy open", async () => {
  const decide = vi.fn(async () => ({ ok: true }));
  setupBridge({ "computerUse.applicationRequest": async () => ({ ...application, afterOpen: true, alreadyAllowed: true }),
    "computerUse.decideApplication": decide });
  render(pending());
  await userEvent.click(await screen.findByRole("button", { name: "继续" }));
  expect(decide).toHaveBeenCalledExactlyOnceWith({ ...request, decision: "choose" });
});

it.each([{ openAndControl: true }, { needsOpen: true, afterOpen: true }, { needsOpen: true, openAndControl: "yes" }])(
  "never grants control from inconsistent opening details %j", async flags => {
    setupBridge({ "computerUse.applicationRequest": vi.fn().mockResolvedValue({ ...application, ...flags }) });
    render(pending());
    expect(await screen.findByRole("alert")).toHaveTextContent("失效");
    expect(screen.queryByRole("button")).toBeNull();
  },
);
