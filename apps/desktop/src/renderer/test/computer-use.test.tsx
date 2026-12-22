import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerUseSelectInput, ComputerUseState, SessionCreateInput } from "@actspace/shared";
import { App } from "../App";
import { Composer, type ComposerProps } from "../components/Composer";
import { PluginsSection } from "../components/extensions/PluginsSection";
import { useComputerUse } from "../components/composer/use-computer-use";
import { TooltipProvider } from "../components/ui/Tooltip";
import { createMockSession, emptyTaskSnapshot, sessionProjection } from "../mock/mock-db";
import { mockUsableModels } from "../mock/fixtures";
import { DEFAULT_RUN_TARGET, RunTargetContext } from "../target/run-target-context";
import { capabilitiesOf } from "../target/run-target";
import { setupBridge, overrideBridge } from "./helpers/bridge";

const title = `Notes — 窗口 A — ${"一个很长的标题".repeat(25)}`;
const waiting = { status: "waiting", title, mode: "background" } as const;
const prepareComputerUse = vi.fn(async () => "s1");
const plus = () => screen.getByRole("button", { name: "添加 Agent、上下文或工具" });
const stop = () => screen.getByRole("button", { name: "停止操控电脑" });
function composer(props: Partial<ComposerProps> = {}) {
  return <TooltipProvider><Composer sessionId="s1" prepareComputerUse={prepareComputerUse} contextSnapshot={null} {...props} /></TooltipProvider>;
}
async function choose(user: ReturnType<typeof userEvent.setup>) {
  await user.click(plus());
  await user.click(await screen.findByRole("option", { name: /操控电脑/ }));
}
async function confirm(user: ReturnType<typeof userEvent.setup>) {
  await choose(user);
  await user.click(await screen.findByRole("button", { name: "选择并授权" }));
}
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("操控电脑 · 本机插件", () => {
  beforeEach(() => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    return () => platform.mockRestore();
  });

  it("saves cursor feedback for the next selection and keeps the current grant and plugin state", async () => {
    const user = userEvent.setup();
    const { db, bridge } = setupBridge({}, "computer-use");
    const input = { sessionId: "s1" };
    const before = await bridge.computerUse.select(input);
    expect(before).toMatchObject({ status: "waiting", mode: "background" });
    const view = render(<PluginsSection query="操控电脑" />);
    const cursor = await screen.findByRole("switch", { name: "显示操作光标" });
    expect(cursor).toBeChecked();
    expect(screen.getByText("下次选窗生效")).toBeVisible();
    screen.getByRole("switch", { name: "操控电脑" }).focus();
    await user.tab();
    expect(cursor).toHaveFocus();
    await user.keyboard(" ");
    await waitFor(() => expect(cursor).not.toBeChecked());
    expect(db.settingsV4.settings.tools).toMatchObject({ computerUseVisualCursor: false, plugins: { "computer-use": true } });
    expect(await bridge.computerUse.getState(input)).toEqual(before);
    expect(screen.queryByRole("button", { name: "立即重启" })).not.toBeInTheDocument();
    view.unmount();
    render(<PluginsSection query="光标" />);
    const saved = await screen.findByRole("switch", { name: "显示操作光标" });
    expect(saved).not.toBeChecked();
    await user.click(saved);
    await waitFor(() => expect(saved).toBeChecked());
    expect(db.settingsV4.settings.tools.computerUseVisualCursor).toBe(true);
  });

  it("keeps the last cursor value when a write fails and retries a conflicting revision once", async () => {
    const user = userEvent.setup();
    const update = vi.fn();
    const { db } = setupBridge({ "settings.updateV4": update }, "computer-use");
    db.settingsV4.settings.tools.computerUseVisualCursor = false;
    update.mockResolvedValueOnce({ ok: false, latest: { ...db.settingsV4, revision: "newer" } })
      .mockRejectedValueOnce(new Error("private path"));
    render(<PluginsSection query="操控电脑" />);
    const cursor = await screen.findByRole("switch", { name: "显示操作光标" });
    await user.click(cursor);
    const group = screen.getByRole("region", { name: "会话插件" });
    expect(await within(group).findByRole("alert")).toHaveTextContent("保存失败");
    expect(update).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenLastCalledWith({ namespace: "tools", expectedRevision: "newer", patch: { computerUseVisualCursor: true } });
    expect(cursor).not.toBeChecked();
    expect(cursor).toBeEnabled();
    expect(document.body.textContent).not.toContain("private path");
  });

  it("lets the user retry a failed cursor read without blocking the plugin switch", async () => {
    const user = userEvent.setup();
    const read = vi.fn().mockRejectedValueOnce(new Error("private path"));
    const { db } = setupBridge({ "settings.getV4": read }, "computer-use");
    read.mockResolvedValue(db.settingsV4);
    render(<PluginsSection query="操控电脑" />);
    const error = await screen.findByRole("alert");
    expect(error).toHaveTextContent("读取操作光标设置失败");
    expect(screen.getByRole("switch", { name: "操控电脑" })).toBeEnabled();
    expect(screen.queryByRole("switch", { name: "显示操作光标" })).not.toBeInTheDocument();
    await user.click(within(error).getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("switch", { name: "显示操作光标" })).toBeChecked();
  });

  it("applies the switch on restart and clears the grant when the plugin is turned off", async () => {
    const user = userEvent.setup();
    const { bridge } = setupBridge({}, "computer-use");
    const input = { sessionId: "s1" };
    await bridge.computerUse.select(input);
    render(<PluginsSection query="操控电脑" />);
    await user.click(await screen.findByRole("switch", { name: "操控电脑" }));
    expect(await screen.findByText("重启后关闭")).toBeVisible();
    expect(screen.queryByRole("switch", { name: "显示操作光标" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "立即重启" }));
    expect(await bridge.computerUse.getState(input)).toMatchObject({ status: "unavailable" });
    await waitFor(() => expect(screen.queryByText("重启后关闭")).not.toBeInTheDocument());
    await user.click(screen.getByRole("switch", { name: "操控电脑" }));
    expect(await screen.findByText("重启后开启")).toBeVisible();
    expect(screen.queryByRole("switch", { name: "显示操作光标" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "立即重启" }));
    expect(await bridge.computerUse.getState(input)).toEqual({ status: "idle" });
    expect(await screen.findByRole("switch", { name: "显示操作光标" })).toBeChecked();
  });
});

describe("操控电脑 · 本机主会话", () => {
  it("uses at most one poll per second, keeps identical snapshots stable and stops after emergency revocation", async () => {
    vi.useFakeTimers();
    try {
      const read = vi.fn(async (): Promise<ComputerUseState> => ({ ...waiting }));
      setupBridge({ "computerUse.getState": read }, "computer-use");
      const { result, rerender, unmount } = renderHook(() => useComputerUse(true, "s1"));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const initial = result.current.view;
      expect(initial?.state).toEqual(waiting);
      rerender();
      await act(async () => { await vi.advanceTimersByTimeAsync(999); });
      expect(read).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(read).toHaveBeenCalledTimes(2);
      expect(result.current.view).toBe(initial);
      read.mockResolvedValueOnce({ ...waiting, mode: "foreground" });
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(result.current.view).toMatchObject({ uncertain: true, state: waiting });
      read.mockResolvedValueOnce({ status: "idle", reason: "emergency_stop" });
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(result.current.monitoring).toBe(false);
      expect(result.current.view?.state).toEqual({ status: "idle", reason: "emergency_stop" });
      await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
      expect(read).toHaveBeenCalledTimes(4);
      unmount();
    } finally { vi.useRealTimers(); }
  });

  it("rechecks ownership when returning during a delayed picker and discards unrelated replies", async () => {
    let releasePicker!: (s: ComputerUseState) => void;
    let releaseOther!: (s: ComputerUseState) => void;
    const picker = new Promise<ComputerUseState>(resolve => { releasePicker = resolve; });
    const other = new Promise<ComputerUseState>(resolve => { releaseOther = resolve; });
    const read = vi.fn(async ({ sessionId }: { sessionId: string }): Promise<ComputerUseState> =>
      sessionId === "s1" ? { status: "idle" } : other);
    setupBridge({ "computerUse.getState": read, "computerUse.select": () => picker }, "computer-use");
    const { result, rerender } = renderHook(id => useComputerUse(true, id), { initialProps: "s1" });
    await waitFor(() => expect(result.current.view?.state?.status).toBe("idle"));
    act(() => { void result.current.command("select", "s1", "background"); });
    rerender("s2");
    expect(result.current.view).toBeUndefined();
    expect(read).toHaveBeenLastCalledWith({ sessionId: "s2" });
    rerender("s1");
    await act(async () => { releaseOther(waiting); releasePicker(waiting); });
    expect(read).toHaveBeenLastCalledWith({ sessionId: "s1" });
    expect(result.current.view?.state?.status).toBe("idle");
    expect(result.current.canSelect).toBe(true);
  });

  it("keeps the plugin off by default, including after enabling it before restart", async () => {
    const user = userEvent.setup();
    const getState = vi.fn();
    const handle = setupBridge({ "computerUse.getState": getState });
    const plugins = await handle.bridge.plugins.list();
    expect(plugins.find(item => item.id === "computer-use")).toMatchObject({ enabled: false, loaded: false });
    await handle.bridge.settings.updateV4({ expectedRevision: handle.db.settingsV4.revision, namespace: "tools", patch: { plugins: { "computer-use": true } } });
    render(composer());
    await user.click(plus());
    expect(screen.queryByText("操控电脑")).not.toBeInTheDocument();
    expect(getState).not.toHaveBeenCalled();
  });

  it("supports keyboard search, explains the grant, and restores focus on Escape without selecting", async () => {
    const user = userEvent.setup();
    const select = vi.fn();
    setupBridge({ "computerUse.select": select }, "computer-use");
    render(composer());
    await user.click(plus());
    await user.type(screen.getByRole("combobox"), "操控");
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("鼠标和键盘");
    expect(dialog).toHaveTextContent("保存在本机");
    expect(dialog).toHaveTextContent("当前模型服务");
    expect(dialog).toHaveTextContent("⌃⌥Esc");
    expect(within(dialog).getByRole("button", { name: "取消" })).toHaveFocus();
    const background = within(dialog).getByRole("radio", { name: "后台操控" });
    expect(background).toBeChecked();
    const guidance = within(dialog).getByRole("status");
    expect(guidance).toHaveTextContent("所选应用留在后台");
    expect(guidance).toHaveTextContent("可以继续使用其他应用");
    expect(guidance).toHaveTextContent("部分应用会忽略后台输入");
    expect(guidance).toHaveTextContent("无法单独操作所选窗口时，Agent 会暂停");
    await user.tab({ shift: true });
    expect(background).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(within(dialog).getByRole("radio", { name: "前台操控" })).toBeChecked();
    expect(dialog).toHaveTextContent("占用鼠标和键盘");
    expect(guidance).not.toHaveTextContent(/后台输入|继续使用其他应用|留在后台/);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByLabelText("消息输入框")).toHaveFocus());
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(prepareComputerUse).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    await choose(user);
    expect(await screen.findByRole("radio", { name: "后台操控" })).toBeChecked();
  });

  it("creates a real session for the initial Composer, transfers the draft and sends to that same id", async () => {
    const user = userEvent.setup();
    const bridge = setupBridge({}, "computer-use");
    const create = vi.fn(async (input: SessionCreateInput) => sessionProjection(createMockSession(bridge.db, input)));
    const select = vi.fn(async ({ sessionId }: ComputerUseSelectInput) => {
      expect(bridge.db.sessions.has(sessionId)).toBe(true);
      return waiting;
    });
    const submit = vi.fn(async () => ({ status: "submission-failed", acknowledgement: "rejected", message: "测试拒绝" }));
    overrideBridge({ "sessions.create": create, "computerUse.select": select, "tasks.submit": submit, "computerUse.getState": async () => waiting });
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "新建会话" }));
    await user.click(await screen.findByLabelText("消息输入框"));
    await user.paste("看看窗口 A");
    await confirm(user);
    await screen.findByText(/发送消息后/);
    expect(create).toHaveBeenCalledOnce();
    expect(select).toHaveBeenCalledOnce();
    const { sessionId } = select.mock.calls[0][0];
    expect(select).toHaveBeenCalledWith({ sessionId, mode: "background" });
    expect(screen.getByText("后台")).toBeVisible();
    expect(screen.queryByText(/切回|置前/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("消息输入框")).toHaveValue("看看窗口 A");
    expect(submit).not.toHaveBeenCalled();
    await user.click(screen.getByLabelText("发送消息"));
    await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({ sessionId, userInput: "看看窗口 A" })));
    expect(submit).not.toHaveBeenCalledWith(expect.objectContaining({ mode: "background" }));
    expect(create).toHaveBeenCalledOnce();
  });

  it("locks the explicit mode while preparing the session and never reuses it after cancelling the picker", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<string>();
    const select = vi.fn(async () => ({ status: "idle", reason: "cancelled" }));
    setupBridge({ "computerUse.select": select }, "computer-use");
    render(composer({ prepareComputerUse: () => pending.promise }));
    await choose(user);
    await user.click(await screen.findByRole("radio", { name: "前台操控" }));
    await user.click(screen.getByRole("button", { name: "选择并授权" }));
    expect(screen.getByRole("radio", { name: "后台操控" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "前台操控" })).toBeChecked();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog")).toBeVisible();
    expect(select).not.toHaveBeenCalled();
    await act(async () => pending.resolve("s1"));
    expect(select).toHaveBeenCalledExactlyOnceWith({ sessionId: "s1", mode: "foreground" });
    await waitFor(() => expect(screen.getByLabelText("消息输入框")).toHaveFocus());
    expect(screen.queryByRole("region", { name: "操控电脑" })).not.toBeInTheDocument();
    await choose(user);
    expect(await screen.findByRole("radio", { name: "后台操控" })).toBeChecked();
  });

  it("keeps Stop but offers no mode or resume for a host that cannot confirm its mode", async () => {
    const user = userEvent.setup();
    const stopRequest = vi.fn(async () => ({ status: "idle" }));
    setupBridge({ "computerUse.getState": async () => ({ status: "paused", title, reason: "focus_lost" }), "computerUse.stop": stopRequest }, "computer-use");
    render(composer());
    expect(await screen.findByRole("alert")).toHaveTextContent(/无法确认操控状态.*⌃⌥Esc/);
    expect(screen.queryByRole("button", { name: "恢复" })).not.toBeInTheDocument();
    expect(screen.queryByText(/后台|前台|切回|置前/)).not.toBeInTheDocument();
    await user.click(stop());
    expect(stopRequest).toHaveBeenCalledExactlyOnceWith({ sessionId: "s1" });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("never offers foreground instructions or resume after a conflicting pause reply", async () => {
    const user = userEvent.setup();
    setupBridge({
      "computerUse.pause": async () => ({ status: "paused", title, mode: "foreground", reason: "focus_lost" }),
    }, "computer-use");
    render(composer());
    await confirm(user);
    await user.click(await screen.findByRole("button", { name: "暂停" }));
    const strip = screen.getByRole("region", { name: "操控电脑" });
    expect(strip).toHaveTextContent(/状态未知.*⌃⌥Esc/);
    expect(strip).not.toHaveTextContent(/后台|前台|切回|置前|暂停|恢复/);
    expect(stop()).toBeEnabled();
    await user.click(stop());
    expect(strip).not.toBeInTheDocument();
  });

  it.each(["target_in_use", "background_unavailable"] as const)("mock pauses on %s only after the first observation", async reason => {
    const previousUrl = window.location.href;
    try {
      window.history.replaceState(null, "", `?mock=computer-use&picker=${reason}`);
      const { bridge: { computerUse }, db } = setupBridge({}, "computer-use");
      const session = { sessionId: "s1" };
      const grant = await computerUse.select(session);
      expect(grant).toMatchObject({ status: "waiting", mode: "background" });
      await computerUse.pause(session);
      await computerUse.resume(session);
      expect(await computerUse.getState(session)).toEqual(grant);
      db.tasks.set("s1", { ...emptyTaskSnapshot("s1"), revision: 1 });
      expect(await computerUse.getState(session)).toEqual({ ...grant, status: "paused", reason });
      expect(await computerUse.select({ ...session, mode: "foreground" })).toMatchObject({ status: "paused", mode: "background" });
      expect(await computerUse.getState({ sessionId: "other" })).toEqual({ status: "busy", reason: "busy" });
      expect(await computerUse.resume(session)).toEqual(grant);
      expect(await computerUse.getState(session)).toEqual({ ...grant, status: "active" });
    } finally { window.history.replaceState(null, "", previousUrl); }
  });

  it("preserves background mode, title and Stop through waiting, pause and resume without a handoff", async () => {
    const user = userEvent.setup();
    const { bridge, db } = setupBridge({}, "computer-use");
    const { rerender } = render(composer());
    await confirm(user);
    const strip = await screen.findByRole("region", { name: "操控电脑" });
    expect(strip).toHaveTextContent("后台");
    expect(strip).toHaveTextContent("等待观察");
    expect(strip).toHaveTextContent("发送消息后");
    expect(strip).not.toHaveTextContent(/切回|置前|15 秒/);
    expect(screen.getByTitle(/窗口 A/)).toHaveClass("truncate", "min-w-0");
    expect(stop()).toBeEnabled();
    db.tasks.set("s1", { ...emptyTaskSnapshot("s1"), revision: 1 });
    rerender(composer({ isStreaming: true }));
    expect(strip).not.toHaveTextContent(/发送消息后|切回|置前|15 秒/);
    await user.click(screen.getByRole("button", { name: "暂停" }));
    expect(strip).toHaveTextContent(/后台.*已暂停/);
    expect(stop()).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "恢复" }));
    expect(strip).toHaveTextContent(/后台.*等待观察/);
    expect(strip).not.toHaveTextContent(/切回|置前|15 秒/);
    expect(await screen.findByText("操控中", {}, { timeout: 2500 })).toBeVisible();
    expect(strip).toHaveTextContent("后台");
    await user.click(stop());
    expect(await bridge.computerUse.getState({ sessionId: "s1" })).toEqual({ status: "idle" });
    expect(screen.queryByTitle(/窗口 A/)).not.toBeInTheDocument();
  });

  it("hands off only after explicit foreground selection, then resets the next grant to background", async () => {
    const user = userEvent.setup();
    const bridge = setupBridge({}, "computer-use");
    const { rerender } = render(composer());
    await user.click(plus());
    await user.type(screen.getByRole("combobox"), "Computer Use");
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("radio", { name: "前台操控" }));
    await user.click(screen.getByRole("button", { name: "选择并授权" }));
    expect(await screen.findByText("等待切回")).toBeVisible();
    expect(screen.getByText("前台")).toBeVisible();
    expect(await bridge.bridge.computerUse.getState({ sessionId: "s1" })).toMatchObject({ mode: "foreground" });
    expect(screen.getByTitle(/窗口 A/)).toHaveClass("truncate", "min-w-0");
    expect(stop()).toBeEnabled();
    bridge.db.tasks.set("s1", { ...emptyTaskSnapshot("s1"), revision: 1 });
    rerender(composer({ isStreaming: true }));
    expect(screen.getByText(/请在 15 秒内切回目标窗口，等待重新观察/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "暂停" }));
    expect(await screen.findByText("已暂停")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "恢复" }));
    expect(await screen.findByText("等待切回")).toBeVisible();
    expect(screen.getByText("前台")).toBeVisible();
    expect(await screen.findByText("操控中", {}, { timeout: 2500 })).toBeVisible();
    await user.click(stop());
    expect(await bridge.bridge.computerUse.getState({ sessionId: "s1" })).toEqual({ status: "idle" });
    expect(screen.queryByTitle(/窗口 A/)).not.toBeInTheDocument();
    rerender(composer());
    await choose(user);
    expect(await screen.findByRole("radio", { name: "后台操控" })).toBeChecked();
  });

  it("explains how to restore focus before Agent keyboard input resumes", async () => {
    setupBridge({ "computerUse.getState": async () => ({ status: "paused", mode: "foreground", title, reason: "focus_lost" }) }, "computer-use");
    render(composer());
    expect(await screen.findByText(/最小化同一应用的其他窗口.*恢复后.*Agent.*单击目标输入框/)).toBeVisible();
    expect(screen.getByRole("button", { name: "恢复" })).toBeEnabled();
    expect(stop()).toBeEnabled();
  });

  it.each([
    ["target_in_use", "所选应用需留在后台，请切换到其他应用后再恢复"],
    ["background_unavailable", "无法安全地只操作所选窗口。请检查弹窗和其他窗口后再恢复"],
    ["focus_lost", "焦点"], ["occluded", "遮挡"],
  ] as const)(
    "restores background pause %s with the original target and no foreground instructions", async (reason, text) => {
      const user = userEvent.setup();
      const resume = vi.fn(async () => waiting);
      const select = vi.fn();
      setupBridge({
        "computerUse.getState": async () => ({ status: "paused", mode: "background", title, reason }),
        "computerUse.resume": resume, "computerUse.select": select,
      }, "computer-use");
      render(composer());
      const strip = await screen.findByRole("region", { name: "操控电脑" });
      expect(strip).toHaveTextContent(/后台.*已暂停/);
      expect(strip).toHaveTextContent(text);
      expect(strip).not.toHaveTextContent(/前台|切回|置前|15 秒/);
      expect(screen.getByTitle(title)).toBeVisible();
      expect(stop()).toBeEnabled();
      await user.click(screen.getByRole("button", { name: "恢复" }));
      expect(resume).toHaveBeenCalledExactlyOnceWith({ sessionId: "s1" });
      expect(strip).toHaveTextContent(/后台.*等待观察/);
      expect(strip).not.toHaveTextContent(/前台|切回|置前|15 秒/);
      expect(select).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["screen_denied", "屏幕与系统音频录制"], ["input_denied", "辅助功能"],
    ["busy", "另一会话或服务"], ["vision_required", "支持图片和工具"],
    ["target_in_use", "所选应用需留在后台，请切换到其他应用后重新选择"], ["background_unavailable", "检查弹窗和其他窗口后重新选择"],
  ] as const)(
    "gives an actionable %s recovery path", async (reason, text) => {
      const user = userEvent.setup();
      const select = vi.fn(async () => ({ status: "idle", reason }));
      setupBridge({ "computerUse.select": select }, "computer-use");
      render(composer());
      await confirm(user);
      expect(await screen.findByRole("alert")).toHaveTextContent(text);
      expect(select).toHaveBeenCalledExactlyOnceWith({ sessionId: "s1", mode: "background" });
      expect(screen.queryByText(/切回|置前|前台|恢复/)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "停止操控电脑" })).not.toBeInTheDocument();
    },
  );

  it("rejects a text-only model before preparing the session", async () => {
    const user = userEvent.setup();
    setupBridge({}, "computer-use");
    const [model] = mockUsableModels();
    render(composer({ defaultModelId: model.key, models: [{ ...model, capabilities: { ...model.capabilities, input: ["text"] } }] }));
    await choose(user);
    expect(await screen.findByText(/操控电脑需要支持图片/)).toBeVisible();
    expect(prepareComputerUse).not.toHaveBeenCalled();
  });

  it("does not expose the picker in remote, non-main, Chat, Plan or engine composers", async () => {
    const user = userEvent.setup();
    const getState = vi.fn();
    setupBridge({ "computerUse.getState": getState }, "computer-use");
    const target = { kind: "remote", hostId: "h", hostName: "server" } as const;
    const { rerender } = render(<RunTargetContext.Provider value={{ ...DEFAULT_RUN_TARGET, target, capabilities: capabilitiesOf(target) }}>{composer()}</RunTargetContext.Provider>);
    await user.click(plus());
    expect(screen.queryByText("操控电脑")).not.toBeInTheDocument();
    expect(getState).not.toHaveBeenCalled();
    for (const props of [{ prepareComputerUse: undefined }, { mode: "chat" }, { mode: "plan" }, { engine: true }] as const) {
      rerender(composer(props));
      if (!screen.queryByRole("combobox")) await user.click(plus());
      expect(screen.queryByText("操控电脑")).not.toBeInTheDocument();
      await user.keyboard("{Escape}");
    }
  });

  it("lets Stop interrupt the picker and discards a reply after revocation", async () => {
    const user = userEvent.setup();
    let resolve!: (state: ComputerUseState) => void;
    const pending = new Promise<ComputerUseState>(done => { resolve = done; });
    const revoke = vi.fn(async () => ({ status: "idle" }));
    setupBridge({ "computerUse.select": () => pending, "computerUse.stop": revoke }, "computer-use");
    render(composer());
    await confirm(user);
    await screen.findByText("正在选窗");
    await user.click(stop());
    expect(revoke).toHaveBeenCalledWith({ sessionId: "s1" });
    await act(async () => resolve(waiting));
    expect(screen.queryByTitle(title)).not.toBeInTheDocument();
  });

  it("sanitizes IPC rejection and retains a way to stop until the host confirms", async () => {
    const user = userEvent.setup();
    setupBridge({ "computerUse.getState": async () => waiting, "computerUse.stop": async () => { throw new Error("/Users/private/path"); } }, "computer-use");
    render(composer());
    await screen.findByText("等待观察");
    await user.click(stop());
    expect(await screen.findByRole("alert")).toHaveTextContent("重试停止");
    expect(document.body.textContent).not.toContain("/Users/private");
    expect(stop()).toBeEnabled();
    overrideBridge({ "computerUse.stop": async () => ({ status: "idle" }) });
    await user.click(stop());
    expect(screen.queryByTitle(title)).not.toBeInTheDocument();
  });
});
