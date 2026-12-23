import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FakeHostsStore, hostsWrapper, fakeClient, fakeConnection, taskSnapshot } from "../../../test/helpers/fake-session";
import { EMPTY_OBSERVATION } from "../../../sessions/session-observer";
import { Composer } from "../Composer";

const wide = (matches: boolean) => Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches, addEventListener() {}, removeEventListener() {} }) });
const composerFor = (overrides: Record<string, unknown> = {}) => ({
  draft: "你好", setDraft: vi.fn(), send: vi.fn(), sending: false, stop: vi.fn(), resume: vi.fn(), resuming: false, cancelQueued: vi.fn(), setModel: vi.fn(), setPermissionMode: vi.fn(),
  model: null, permissionMode: "default", error: null, clearError: vi.fn(), connected: true, maintenance: false, ...overrides,
});
const observation = { ...EMPTY_OBSERVATION, disconnected: false, loadOlder: vi.fn(), applyTasks: vi.fn(), refresh: vi.fn() };
const view = (composer: ReturnType<typeof composerFor>, denied = false) => render(
  <Composer hostId="h1" observation={observation as never} composer={composer as never} awaitingApproval={false} queued={[]} denied={denied} focusSignal={denied ? 1 : 0} />,
  { wrapper: hostsWrapper(new FakeHostsStore(fakeConnection(fakeClient(() => null)))) },
);

it("Enter sends on wide screens and inserts a newline on narrow ones", async () => {
  wide(true);
  const a = composerFor();
  view(a);
  await userEvent.type(screen.getByLabelText("消息"), "{Enter}");
  expect(a.send).toHaveBeenCalledTimes(1);
  document.body.innerHTML = "";
  wide(false);
  const b = composerFor();
  view(b);
  await userEvent.type(screen.getByLabelText("消息"), "{Enter}");
  expect(b.send).not.toHaveBeenCalled();
});

it.each([
  { running: true, paused: false, pending: false, label: "加入队列" },
  { running: false, paused: true, pending: true, label: "加入队列" },
  { running: false, paused: true, pending: false, label: "发送" },
])("describes the actual submit action when running=$running paused=$paused pending=$pending", async ({ running, paused, pending, label }) => {
  wide(false);
  const composer = composerFor();
  const tasks = taskSnapshot({ paused, queue: pending ? ["t1"] : [] });
  const queued = pending ? [{ taskId: "t1", text: "第一个问题" }] : [];
  render(<Composer hostId="h1" observation={{ ...observation, running, tasks } as never} composer={composer as never} awaitingApproval={false} queued={queued} denied={false} focusSignal={0} />, { wrapper: hostsWrapper(new FakeHostsStore(fakeConnection(fakeClient(() => null)))) });
  const button = screen.getByRole("button", { name: label });
  expect(button).toHaveAttribute("title", label);
  await userEvent.click(button);
  expect(composer.send).toHaveBeenCalledTimes(1);
  expect(composer.resume).not.toHaveBeenCalled();
});

it("shows the deny placeholder and focuses the input", () => {
  wide(false);
  view(composerFor({ draft: "" }), true);
  const input = screen.getByLabelText("消息");
  expect(input).toHaveAttribute("placeholder", "告诉 Agent 应该怎么做…");
  expect(input).toHaveFocus();
});

it("disables input and send while disconnected", () => {
  wide(false);
  view(composerFor({ connected: false }));
  expect(screen.getByLabelText("消息")).toBeDisabled();
  expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
  expect(screen.getByLabelText("消息")).toHaveAttribute("placeholder", "已断开，正在重连…");
});

it.each([false, true])("shows a paused queue even without items and guards resume when disconnected=%s", async (disconnected) => {
  wide(false);
  const composer = composerFor({ connected: !disconnected });
  render(<Composer hostId="h1" observation={{ ...observation, tasks: taskSnapshot({ paused: true }) } as never} composer={composer as never} awaitingApproval={false} queued={[]} denied={false} focusSignal={0} />, { wrapper: hostsWrapper(new FakeHostsStore(fakeConnection(fakeClient(() => null)))) });
  expect(screen.getByText("队列已暂停")).toBeVisible();
  const resume = screen.getByRole("button", { name: "继续发送" });
  if (disconnected) expect(resume).toBeDisabled(); else expect(resume).toBeEnabled();
  await userEvent.click(resume);
  expect(composer.resume).toHaveBeenCalledTimes(disconnected ? 0 : 1);
});

it("shows 服务器默认 on the chip and opens a menu with models and permission modes", async () => {
  wide(false);
  const composer = composerFor();
  view(composer);
  const chip = screen.getByRole("button", { name: "模型和权限" });
  expect(chip).toHaveTextContent("服务器默认");
  await userEvent.click(chip);
  expect(screen.getByText("模型")).toBeVisible();
  expect(screen.getByRole("radio", { name: /跟随服务器（mock）/ })).toHaveAttribute("aria-checked", "true");
  await userEvent.click(screen.getByRole("radio", { name: "mock" }));
  expect(composer.setModel).toHaveBeenCalledWith("mock/mock");
  expect(screen.queryByText("权限模式")).toBeNull();
});

it("closes the menu on a second tap, including during a full-access confirmation", async () => {
  wide(false);
  const user = userEvent.setup();
  const composer = composerFor();
  view(composer);
  const chip = screen.getByRole("button", { name: "模型和权限" });
  await user.click(chip);
  await user.click(chip);
  expect(chip).toHaveAttribute("aria-expanded", "false");
  await user.click(chip);
  await user.click(screen.getByRole("radio", { name: /完全权限/ }));
  await user.click(chip);
  expect(screen.queryByText("开启完全权限？")).toBeNull();
  expect(chip).toHaveAttribute("aria-expanded", "false");
  await user.click(chip);
  expect(screen.getByText("权限模式")).toBeVisible();
  await user.click(screen.getByLabelText("消息"));
  expect(chip).toHaveAttribute("aria-expanded", "false");
  expect(composer.setPermissionMode).not.toHaveBeenCalled();
});

it("switches the permission mode and asks before turning on full access", async () => {
  wide(false);
  const composer = composerFor();
  view(composer);
  await userEvent.click(screen.getByRole("button", { name: "模型和权限" }));
  await userEvent.click(screen.getByRole("radio", { name: /替我审批/ }));
  expect(composer.setPermissionMode).toHaveBeenCalledWith("auto-review");
  await userEvent.click(screen.getByRole("button", { name: "模型和权限" }));
  await userEvent.click(screen.getByRole("radio", { name: /完全权限/ }));
  expect(composer.setPermissionMode).toHaveBeenCalledTimes(1);
  expect(screen.getByText("开启完全权限？")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "开启" }));
  expect(composer.setPermissionMode).toHaveBeenLastCalledWith("full-access");
});

it("shows the maintenance line above the input and disables sending", () => {
  wide(false);
  view(composerFor({ maintenance: true }));
  expect(screen.getByText("服务器维护中，暂时不能发送")).toBeVisible();
  expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
});

it.each([true, false])("keeps queued messages visible and requires a connection to withdraw, connected=%s", async connected => {
  wide(false);
  const composer = composerFor({ connected });
  render(<Composer hostId="h1" observation={observation as never} composer={composer as never} awaitingApproval={false} queued={[{ taskId: "t1", text: "再查一下日志" } as never]} denied={false} focusSignal={0} />, { wrapper: hostsWrapper(new FakeHostsStore(fakeConnection(fakeClient(() => null)))) });
  expect(screen.getByText("再查一下日志")).toBeVisible();
  const button = screen.getByRole("button", { name: "撤回" });
  if (!connected) expect(button).toBeDisabled();
  await userEvent.click(button);
  if (connected) expect(composer.cancelQueued).toHaveBeenCalledWith("t1");
  else expect(composer.cancelQueued).not.toHaveBeenCalled();
});
