import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerUseSystemPermissions } from "@actspace/shared";
import { PluginsSection } from "../components/extensions/PluginsSection";
import { SettingsPage } from "../components/settings/SettingsPage";
import { createComputerUsePermissions } from "../mock/computer-use-permissions";
import { setupBridge } from "./helpers/bridge";

const none = { accessibility: false, screenRecording: false };
const both = { accessibility: true, screenRecording: true };
const grantButtons = () => screen.queryAllByRole("button", { name: /去授权/ });
const refocus = () => act(async () => { window.dispatchEvent(new Event("focus")); });
const settings = () => <SettingsPage onBack={vi.fn()} initialSection="tools" />;

beforeEach(() => {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  const url = window.location.href;
  return () => {
    cleanup();
    platform.mockRestore();
    window.history.replaceState(null, "", url);
  };
});
afterEach(() => { vi.useRealTimers(); });

describe("操控电脑 · 系统权限", () => {
  it("checks passively on enable before restart, requests one permission per click, and stops on disable", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "?mock=computer-use&plugin=off&permissions=none");
    const permissions = vi.fn(createComputerUsePermissions(new URLSearchParams(window.location.search)));
    setupBridge({ "computerUse.permissions": permissions }, "computer-use");
    render(<PluginsSection query="操控电脑" />);
    const toggle = await screen.findByRole("switch", { name: "操控电脑" });
    expect(toggle).not.toBeChecked();
    await refocus();
    expect(permissions).not.toHaveBeenCalled();
    await user.click(toggle);
    expect(await screen.findByText("重启后开启")).toBeVisible();
    expect(await screen.findByRole("heading", { name: "macOS 系统权限" })).toBeVisible();
    expect(permissions.mock.calls).toEqual([[{}]]);
    expect(grantButtons()).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "重置应用授权" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "为辅助功能去授权" }));
    expect(permissions).toHaveBeenLastCalledWith({ request: "accessibility" });
    expect(grantButtons()).toHaveLength(1);
    expect(screen.getByText("已允许")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "为屏幕录制去授权" }));
    expect(permissions).toHaveBeenLastCalledWith({ request: "screenRecording" });
    expect(grantButtons()).toHaveLength(0);
    expect(screen.getAllByText("已允许")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "立即重启" })).toBeEnabled();
    await user.click(toggle);
    expect(screen.queryByText("macOS 系统权限")).not.toBeInTheDocument();
    await refocus();
    expect(permissions).toHaveBeenCalledTimes(3);
  });

  it("updates on focus without polling and ignores late results from previous reads", async () => {
    vi.useFakeTimers();
    const stale = Promise.withResolvers<ComputerUseSystemPermissions>();
    const permissions = vi.fn().mockResolvedValueOnce({ ...none, screenRecording: true })
      .mockReturnValueOnce(stale.promise).mockResolvedValueOnce(both).mockResolvedValueOnce(none);
    setupBridge({ "computerUse.permissions": permissions }, "computer-use");
    const view = render(<PluginsSection query="屏幕录制" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(grantButtons()).toHaveLength(1);
    expect(screen.getByRole("button", { name: "为辅助功能去授权" })).toBeVisible();
    expect(permissions.mock.calls).toEqual([[{}]]);
    await refocus();
    await refocus();
    await act(async () => { stale.resolve(none); });
    expect(screen.getAllByText("已允许")).toHaveLength(2);
    await refocus();
    expect(grantButtons()).toHaveLength(2);
    view.unmount();
    await refocus();
    expect(permissions.mock.calls).toEqual([[{}], [{}], [{}], [{}]]);
  });

  it("keeps mock system permissions across restarts and revokes only control when resetting applications", async () => {
    window.history.replaceState(null, "", "?mock=computer-use&permissions=accessibility");
    const { bridge } = setupBridge({}, "computer-use");
    const api = bridge.computerUse;
    const session = { sessionId: "s" };
    expect(await api.select(session)).toMatchObject({ status: "idle", reason: "screen_denied" });
    expect(await api.permissions({})).toEqual({ ...none, accessibility: true });
    expect(await api.permissions({ request: "screenRecording" })).toEqual(both);
    await bridge.app.relaunch();
    expect(await api.select(session)).toMatchObject({ status: "waiting" });
    await api.resetApplications({});
    expect(await api.getState(session)).toEqual({ status: "idle" });
    expect(await api.permissions({})).toEqual(both);
  });

  it("shows where to restore a denied permission, then clears the hint on return from system settings", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<ComputerUseSystemPermissions>();
    const permissions = vi.fn().mockResolvedValueOnce(none).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(both);
    setupBridge({ "computerUse.permissions": permissions }, "computer-use");
    render(<PluginsSection query="操控电脑" />);
    const button = await screen.findByRole("button", { name: "为屏幕录制去授权" });
    await user.dblClick(button);
    expect(button).toBeDisabled();
    expect(permissions.mock.calls).toEqual([[{}], [{ request: "screenRecording" }]]);
    await act(async () => { pending.resolve(none); });
    expect(screen.getByText(/隐私与安全性 › 屏幕与系统音频录制/)).toHaveTextContent("如系统提示重启，请重启后再检查。");
    expect(button).toBeEnabled();
    await refocus();
    expect(screen.queryByText(/隐私与安全性/)).not.toBeInTheDocument();
    expect(grantButtons()).toHaveLength(0);
  });

  it("shows safe errors, retries reads passively, and never reports a grant on failed request", async () => {
    const user = userEvent.setup();
    const permissions = vi.fn().mockRejectedValueOnce(new Error("private path")).mockResolvedValueOnce(none)
      .mockRejectedValueOnce(new Error("private path")).mockResolvedValueOnce(none);
    setupBridge({ "computerUse.permissions": permissions }, "computer-use");
    render(<PluginsSection query="辅助功能" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("读取系统权限失败");
    expect(grantButtons()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "重试" }));
    await user.click(screen.getByRole("button", { name: "为屏幕录制去授权" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("请求系统权限失败");
    expect(screen.queryByText("已允许")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("private path");
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(permissions.mock.calls).toEqual([[{}], [{}], [{ request: "screenRecording" }], [{}]]);
    expect(grantButtons()).toHaveLength(2);
  });

  it.each(["Win32", "Linux x86_64"])("does not offer macOS grants or enable an unsupported plugin on %s", async platform => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const permissions = vi.fn();
    setupBridge({ "computerUse.permissions": permissions });
    const view = render(<PluginsSection query="操控电脑" />);
    expect(await screen.findByRole("switch", { name: "操控电脑" })).toBeDisabled();
    expect(screen.getByText("仅支持 macOS 15.2 及以上版本。")).toBeVisible();
    expect(permissions).not.toHaveBeenCalled();
    view.unmount();
    render(settings());
    await screen.findByRole("heading", { name: "工具" });
    expect(screen.queryByRole("button", { name: "重置应用授权" })).not.toBeInTheDocument();
  });
});

it("confirms a local reset even when the plugin is off, handles errors and keeps macOS permissions separate", async () => {
  const user = userEvent.setup();
  const permissions = vi.fn();
  const reset = vi.fn().mockRejectedValueOnce(new Error("private path")).mockResolvedValueOnce({ ok: true });
  setupBridge({ "computerUse.permissions": permissions, "computerUse.resetApplications": reset });
  render(settings());
  const trigger = await screen.findByRole("button", { name: "重置应用授权" });
  expect(screen.getByRole("heading", { name: "操控电脑", level: 3 })).toBeVisible();
  await user.click(trigger);
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent("macOS 系统权限不变");
  expect(dialog).toHaveTextContent("本机所有工作区");
  expect(within(dialog).getByRole("button", { name: "取消" })).toHaveFocus();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(reset).not.toHaveBeenCalled();
  await user.click(trigger);
  const confirm = await screen.findByRole("button", { name: "重置" });
  await user.click(confirm);
  expect(await screen.findByRole("alert")).toHaveTextContent("重置应用授权失败");
  expect(document.body.textContent).not.toContain("private path");
  await user.click(confirm);
  expect(await screen.findByText("应用授权已重置")).toBeVisible();
  expect(reset.mock.calls).toEqual([[{}], [{}]]);
  expect(permissions).not.toHaveBeenCalled();
});

it("confirms recovery after a signature change, resets only missing access and re-requests it", async () => {
  const user = userEvent.setup();
  const permissions = vi.fn().mockResolvedValue({ ...none, screenRecording: true, recovery: "changed" });
  const reset = vi.fn().mockResolvedValue({ reset: ["accessibility"], failed: [] });
  setupBridge({ "computerUse.permissions": permissions, "computerUse.resetSystemPermissions": reset }, "computer-use");
  render(<PluginsSection query="操控电脑" />);
  expect(await screen.findByText("更新后需重新授权")).toBeVisible();
  const trigger = screen.getByRole("button", { name: "重置并授权" });
  await user.click(trigger);
  const modal = await screen.findByRole("alertdialog");
  expect(modal).toHaveTextContent("辅助功能");
  expect(modal).not.toHaveTextContent("屏幕录制");
  await user.keyboard("{Escape}");
  expect(reset).not.toHaveBeenCalled();
  await user.click(trigger);
  permissions.mockResolvedValue(both);
  await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "重置并授权" }));
  expect(reset.mock.calls).toEqual([["accessibility"]]);
  expect(permissions).toHaveBeenLastCalledWith({ request: "accessibility" });
  expect(screen.getAllByText("已允许")).toHaveLength(2);
  expect(screen.queryByText("更新后需重新授权")).not.toBeInTheDocument();
});

it("offers recovery without claiming a signature change on legacy installs and retries only failures", async () => {
  const user = userEvent.setup();
  const permissions = vi.fn().mockResolvedValue({ ...none, recovery: "adhoc" });
  const reset = vi.fn().mockResolvedValueOnce({ reset: ["accessibility"], failed: ["screenRecording"] })
    .mockResolvedValueOnce({ reset: ["screenRecording"], failed: [] });
  setupBridge({ "computerUse.permissions": permissions, "computerUse.resetSystemPermissions": reset }, "computer-use");
  render(<PluginsSection query="操控电脑" />);
  expect(await screen.findByText("系统开关已打开却无法使用？")).toBeVisible();
  expect(screen.queryByText("更新后需重新授权")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "重置并授权" }));
  const modal = within(await screen.findByRole("alertdialog"));
  await user.click(modal.getByRole("button", { name: "重置并授权" }));
  expect(await modal.findByRole("alert")).toHaveTextContent("辅助功能已重置。屏幕录制重置失败");
  expect(permissions.mock.calls).toEqual([[{}], [{}]]);
  await user.click(modal.getByRole("button", { name: "重置并授权" }));
  expect(reset.mock.calls).toEqual([["both"], ["screenRecording"]]);
  expect(permissions).toHaveBeenLastCalledWith({ request: "screenRecording" });
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(screen.queryByText("已允许")).not.toBeInTheDocument();
  expect(grantButtons()).toHaveLength(2);
});

it("keeps reset errors private and leaves the dialog open", async () => {
  const user = userEvent.setup();
  const permissions = vi.fn().mockResolvedValue({ ...none, recovery: "changed" });
  const reset = vi.fn().mockRejectedValue(new Error("private path"));
  setupBridge({ "computerUse.permissions": permissions, "computerUse.resetSystemPermissions": reset }, "computer-use");
  render(<PluginsSection query="操控电脑" />);
  await user.click(await screen.findByRole("button", { name: "重置并授权" }));
  const modal = within(await screen.findByRole("alertdialog"));
  await user.click(modal.getByRole("button", { name: "重置并授权" }));
  expect(await modal.findByRole("alert")).toHaveTextContent("无法重置系统权限");
  expect(document.body.textContent).not.toContain("private path");
  expect(permissions.mock.calls).toEqual([[{}]]);
});
