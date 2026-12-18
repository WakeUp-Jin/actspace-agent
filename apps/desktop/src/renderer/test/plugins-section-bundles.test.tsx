import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginBundlesState } from "@actspace/shared";
import { createEmptyStreamingState, type SessionRunState } from "@actspace/client/live";
import { ExtensionsPage } from "../components/extensions/ExtensionsPage";
import { PluginFallbackToast } from "../components/PluginFallbackToast";
import { createMockBundles } from "../mock/plugins-fixture";
import { createLiveRunStore } from "../session/live-runs/live-run-store";
import { LiveRunsProvider } from "../session/live-runs/live-runs-context";
import { extensionPlugins } from "./fixtures/extensionsFixture";
import { setupBridge } from "./helpers/bridge";

function mockState(overrides: Partial<PluginBundlesState> = {}): PluginBundlesState {
  const settings = { tools: {} } as never;
  return { ...createMockBundles().get(settings), ...overrides };
}

async function openPluginsTab(ui: ReactNode = <ExtensionsPage />) {
  const user = userEvent.setup();
  render(ui);
  await user.click(await screen.findByRole("tab", { name: "插件" }));
  const group = await screen.findByRole("region", { name: "自写插件包" });
  return { user, group };
}

beforeEach(() => { window.localStorage.clear(); });

describe("自写插件包 group in 扩展 › 插件", () => {
  it("lists the bundles with their state, tools and the replaced built-in", async () => {
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState()) });
    const { group } = await openPluginsTab();

    const weather = within(group).getByText("weather-tool").closest("[data-bundle]") as HTMLElement;
    expect(within(weather).getByText("运行中")).toBeVisible();
    expect(within(weather).getByText("weather_lookup")).toBeVisible();
    expect(within(weather).getByRole("switch", { name: "weather-tool" })).toBeChecked();

    const logging = within(group).getByText("read-file-logging").closest("[data-bundle]") as HTMLElement;
    expect(within(logging).getByText(/替换内置/)).toBeVisible();

    const failed = within(group).getByText("side-chat-tweak").closest("[data-bundle]") as HTMLElement;
    expect(within(failed).getByText("加载失败")).toBeVisible();
    expect(within(failed).getByText("TypeError: host.sessions.create is not a function")).toBeVisible();
  });

  it("shows one gray line for the context text entries and Skills a bundle carries", async () => {
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState()) });
    const { group } = await openPluginsTab();

    // 只带上下文文件的包没有插件，但仍然显示成运行中，并写明改了几个文本条目、带了几个 Skill。
    const kit = within(group).getByText("review-kit").closest("[data-bundle]") as HTMLElement;
    expect(within(kit).getByText("运行中")).toBeVisible();
    expect(within(kit).getByText("改了 1 个文本条目")).toBeVisible();
    expect(within(kit).getByText("带了 1 个 Skill")).toBeVisible();
    const hints = within(group).getByText("read-hints").closest("[data-bundle]") as HTMLElement;
    expect(within(hints).getByText("改了 2 个文本条目")).toBeVisible();
    expect(within(hints).queryByText(/个 Skill/)).toBeNull();
    // 没有上下文改动的包不显示这一行。
    const logging = within(group).getByText("read-file-logging").closest("[data-bundle]") as HTMLElement;
    expect(within(logging).queryByText(/个文本条目/)).toBeNull();
  });

  it("marks the replaced row of the built-in list", async () => {
    const row = { id: "filesystem-read", title: "读文件", description: "读取工作区文件", scope: "session" as const, directory: "filesystem", canDisable: false, loaded: true, enabled: true };
    setupBridge({
      "plugins.getBundles": vi.fn(async () => mockState()),
      "plugins.list": vi.fn(async () => [...extensionPlugins(), row]),
    });
    const { user } = await openPluginsTab();
    // 内置行默认折叠；搜索会把它们展开。
    await user.type(screen.getByRole("searchbox"), "读文件");
    expect(await screen.findByText("已被 read-file-logging 替换")).toBeVisible();
  });

  it("marks a built-in row that a bundle or harness.yml turned off", async () => {
    const row = (id: string, title: string) => ({ id, title, description: "d", scope: "session" as const, directory: id, canDisable: false, loaded: true, enabled: true });
    setupBridge({
      "plugins.getBundles": vi.fn(async () => mockState({ builtinMarks: [{ id: "auto-review", disabledBy: "weather-tool" }, { id: "sandbox", disabledBy: "harness.yml" }] })),
      "plugins.list": vi.fn(async () => [...extensionPlugins(), row("auto-review", "自动审批"), row("sandbox", "沙箱")]),
    });
    const { user } = await openPluginsTab();
    await user.type(screen.getByRole("searchbox"), "自动审批");
    expect(await screen.findByText("已被 weather-tool 停用")).toBeVisible();
    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "沙箱");
    expect(await screen.findByText("已被 harness.yml 停用")).toBeVisible();
  });

  it("shows the empty state without the master switch", async () => {
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState({ bundles: [], builtinMarks: [], fallback: null, pendingRestart: null })) });
    const { group } = await openPluginsTab();
    expect(within(group).getByText("暂无自写插件包")).toBeVisible();
    expect(within(group).queryByRole("switch", { name: "停用全部自写插件" })).toBeNull();
  });

  it("offers a retry when reading fails", async () => {
    const getBundles = vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValue(mockState());
    setupBridge({ "plugins.getBundles": getBundles });
    const { user, group } = await openPluginsTab();
    expect(await within(group).findByText("读取自写插件包失败，请重试。")).toBeVisible();
    await user.click(within(group).getByRole("button", { name: "重试" }));
    expect(await within(group).findByText("weather-tool")).toBeVisible();
  });

  it("toggles a bundle and shows when it takes effect", async () => {
    const setBundleEnabled = vi.fn(async () => ({ application: "applied" as const, effective: "next-step" as const, nextStep: "" }));
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState()), "plugins.setBundleEnabled": setBundleEnabled });
    const { user, group } = await openPluginsTab();
    await user.click(await within(group).findByRole("switch", { name: "weather-tool" }));
    await waitFor(() => expect(setBundleEnabled).toHaveBeenCalledWith({ bundle: "weather-tool", enabled: false }));
    expect(await within(group).findByText("下一步生效")).toBeVisible();
  });

  it("says 已生效 when the switch was applied on the spot because nothing was running", async () => {
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState()), "plugins.setBundleEnabled": vi.fn(async () => ({ application: "applied" as const, effective: "idle" as const, nextStep: "" })) });
    const { user, group } = await openPluginsTab();
    await user.click(await within(group).findByRole("switch", { name: "weather-tool" }));
    expect(await within(group).findByText("已生效")).toBeVisible();
  });

  it("treats pending-idle as a normal result: 空闲后生效", async () => {
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState()), "plugins.setBundleEnabled": vi.fn(async () => ({ application: "pending-idle" as const, effective: "idle" as const, nextStep: "" })) });
    const { user, group } = await openPluginsTab();
    await user.click(await within(group).findByRole("switch", { name: "weather-tool" }));
    expect(await within(group).findByText("空闲后生效")).toBeVisible();
    expect(within(group).queryByRole("alert")).toBeNull();
  });

  it("re-reads when the window comes back, so a waiting-for-idle edit shows up without leaving the page", async () => {
    const getBundles = vi.fn(async () => mockState());
    setupBridge({ "plugins.getBundles": getBundles });
    const { group } = await openPluginsTab();
    expect(within(group).queryByText("有 1 项修改在等待空闲")).toBeNull();

    getBundles.mockImplementation(async () => mockState({ pendingIdle: { edit: "weather-tool", commit: "abc1234" } }));
    window.dispatchEvent(new Event("focus"));
    expect(await within(group).findByText("有 1 项修改在等待空闲")).toBeVisible();
  });

  it("shows the restart timing for a restart-required result", async () => {
    setupBridge({
      "plugins.getBundles": vi.fn(async () => mockState()),
      "plugins.setBundleEnabled": vi.fn(async () => ({ application: "restart-required" as const, nextStep: "" })),
    });
    const { user, group } = await openPluginsTab();
    await user.click(await within(group).findByRole("switch", { name: "weather-tool" }));
    expect(await within(group).findByText("重启后生效")).toBeVisible();
  });

  it("shows the Host's reason and judgement when enabling fails", async () => {
    setupBridge({
      "plugins.getBundles": vi.fn(async () => mockState({ bundles: mockState().bundles.map((bundle) => ({ ...bundle, enabled: bundle.name === "side-chat-tweak" ? false : bundle.enabled, status: bundle.name === "side-chat-tweak" ? "disabled" as const : bundle.status })) })),
      "plugins.setBundleEnabled": vi.fn(async (input) => createMockBundles().setEnabled(input)),
    });
    const { user, group } = await openPluginsTab();
    await user.click(await within(group).findByRole("switch", { name: "side-chat-tweak" }));
    const alert = await within(group).findByRole("alert");
    expect(alert).toHaveTextContent("TypeError: host.sessions.create is not a function（这个包调用了 Host 没有的接口）");
  });

  it.each([
    ["bundle", "插件包 side-chat-tweak 加载失败，已跳过", "approved" as const],
    ["harness", "自写插件出错，启动回退了", "last-good" as const],
    ["host", "Host 插件出错，启动回退了", "builtin" as const],
  ])("shows the %s fallback banner and expands the full error", async (scope, title, level) => {
    const base = mockState();
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState({ level, fallback: { ...base.fallback!, scope: scope as "bundle" } })) });
    const { user, group } = await openPluginsTab();
    expect(await within(group).findByText(title)).toBeVisible();
    expect(within(group).getByText(/harness_inspect/)).toBeVisible();
    expect(within(group).queryByText(/at create \(plugins/)).toBeNull();
    await user.click(within(group).getByRole("button", { name: "查看完整错误" }));
    expect(within(group).getByText(/at create \(plugins/)).toBeVisible();
  });

  it("shows the reason while the edit behind a fallback to the approved version is unresolved", async () => {
    const base = mockState();
    const failure = { message: "actspace: Cordis startup failed\nW5_HOST_APPLY_BOOM", stack: "    at apply (plugins/side-chat/src/plugin.ts:3:9)", pluginId: "custom.w5-side-chat" };
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState({
      level: "approved",
      bundles: base.bundles.map((bundle) => ({ ...bundle, status: bundle.status === "failed" ? "running" as const : bundle.status })),
      fallback: { ...base.fallback!, scope: "host", failure },
      fallbackEdit: "w5-host-throws",
    })) });
    const { user, group } = await openPluginsTab();
    expect(await within(group).findByText("Host 插件出错，启动回退了")).toBeVisible();
    expect(within(group).getByText("修改 w5-host-throws 重启后加载失败，这次修改没有生效，已回到已批准的版本。")).toBeVisible();
    expect(within(group).getByText("错误：custom.w5-side-chat：actspace: Cordis startup failed")).toBeVisible();
    await user.click(within(group).getByRole("button", { name: "查看完整错误" }));
    expect(within(group).getByText(/at apply \(plugins\/side-chat/)).toBeVisible();
  });

  it("hides an approved-level fallback once its edit is resolved", async () => {
    const base = mockState();
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState({
      level: "approved",
      bundles: base.bundles.map((bundle) => ({ ...bundle, status: bundle.status === "failed" ? "running" as const : bundle.status })),
      fallback: { ...base.fallback!, scope: "host" },
      fallbackEdit: null,
    })) });
    const { group } = await openPluginsTab();
    await within(group).findByText("weather-tool");
    expect(within(group).queryByText("Host 插件出错，启动回退了")).toBeNull();
  });

  it("hides the fallback banner when the record no longer applies", async () => {
    const base = mockState();
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState({ bundles: base.bundles.map((bundle) => ({ ...bundle, status: bundle.status === "failed" ? "running" : bundle.status })) })) });
    const { group } = await openPluginsTab();
    await within(group).findByText("weather-tool");
    expect(within(group).queryByText(/加载失败，已跳过/)).toBeNull();
  });

  it("shows the restart banner for a pending edit", async () => {
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState()) });
    const { group } = await openPluginsTab();
    expect(await within(group).findByText("有 1 项修改在等待重启")).toBeVisible();
  });

  it("shows the idle banner with how many are still running, and restarts from it", async () => {
    const user = userEvent.setup();
    const relaunch = vi.fn(async () => undefined);
    setupBridge({
      "plugins.getBundles": vi.fn(async () => mockState({ pendingRestart: null, pendingIdle: { edit: "quiet-bash", commit: "b7d02e1" }, harnessUsers: 3 })),
      "app.relaunch": relaunch,
    });
    render(<ExtensionsPage />);
    await user.click(await screen.findByRole("tab", { name: "插件" }));
    const group = await screen.findByRole("region", { name: "自写插件包" });
    expect(await within(group).findByText("有 1 项修改在等待空闲")).toBeVisible();
    expect(within(group).getByText("quiet-bash 等进行中的对话都结束后生效，现在还有 3 个在运行。")).toBeVisible();
    expect(within(group).queryByText("有 1 项修改在等待重启")).toBeNull();
    await user.click(within(group).getByRole("button", { name: "立即重启" }));
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
  });

  it("writes the master switch to settings and then asks for a restart", async () => {
    const updateV4 = vi.fn();
    const handle = setupBridge({});
    const base = handle.db.settingsV4;
    updateV4.mockImplementation(async (input: { namespace: string; patch: Record<string, unknown> }) => ({ ok: true, snapshot: { ...base, revision: base.revision + 1, settings: { ...base.settings, [input.namespace]: { ...base.settings.tools, ...input.patch } } } }));
    let disabled = false;
    setupBridge({
      "settings.updateV4": vi.fn(async (input) => { disabled = (input.patch as { customPluginsDisabled?: boolean }).customPluginsDisabled === true; return updateV4(input); }),
      "plugins.getBundles": vi.fn(async () => mockState({ customDisabled: disabled, customDisabledAtStart: false })),
    });
    const { user, group } = await openPluginsTab();
    expect(within(group).queryByText("重启后停用")).toBeNull();
    await user.click(await within(group).findByRole("switch", { name: "停用全部自写插件" }));
    await waitFor(() => expect(updateV4).toHaveBeenCalledWith(expect.objectContaining({ namespace: "tools", patch: { customPluginsDisabled: true } })));
    // 每个启用的包一行：weather-tool、read-hints、review-kit 和 read-file-logging。
    expect((await within(group).findAllByText("重启后停用")).length).toBe(4);
    // 行变淡、单个开关不可用。
    expect(within(group).getByRole("switch", { name: "weather-tool" })).toBeDisabled();
    expect(within(group).getAllByRole("button", { name: "立即重启" }).length).toBeGreaterThan(0);
  });

  it("confirms the restart when sessions are running", async () => {
    const relaunch = vi.fn(async () => undefined);
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState()), "app.relaunch": relaunch });
    const store = createLiveRunStore();
    const run: SessionRunState = { sessionId: "s1", agentRunId: "r1", state: createEmptyStreamingState(), userBlock: null, aborting: false };
    store.start(run);
    const { user, group } = await openPluginsTab(<LiveRunsProvider store={store}><ExtensionsPage /></LiveRunsProvider>);
    await user.click(await within(group).findByRole("button", { name: "立即重启" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("有 1 个会话正在运行，重启会停止它们。")).toBeVisible();
    expect(relaunch).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "重启" }));
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
  });
});

describe("PluginFallbackToast", () => {
  it("can dismiss the startup notice without opening plugins or waiting for the timer", async () => {
    window.localStorage.removeItem("actspace.plugin-fallback-notified");
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState()) });
    const onOpen = vi.fn();
    render(<PluginFallbackToast onOpen={onOpen} />);
    const toast = await screen.findByRole("status");
    await userEvent.click(within(toast).getByRole("button", { name: "关闭插件提示" }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("shows once per fallback record and opens the plugin page", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState()) });
    const first = render(<PluginFallbackToast onOpen={onOpen} />);
    const toast = await screen.findByRole("status");
    expect(toast).toHaveTextContent("插件包 side-chat-tweak 加载失败，已跳过");
    await user.click(within(toast).getByRole("button", { name: "查看" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
    first.unmount();

    // 同一条记录再次启动不再提示。
    render(<PluginFallbackToast onOpen={onOpen} />);
    await waitFor(() => expect(window.localStorage.getItem("actspace.plugin-fallback-notified")).toBe("2026-11-29T01:20:00.000Z"));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("tells about a fallback to the approved version while its edit is unresolved, once", async () => {
    const base = mockState();
    window.localStorage.removeItem("actspace.plugin-fallback-notified");
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState({ level: "approved", fallback: { ...base.fallback!, scope: "host", at: "2026-11-29T13:30:21.965Z" }, fallbackEdit: "w5r-host-throws" })) });
    const first = render(<PluginFallbackToast onOpen={() => undefined} />);
    expect(await screen.findByRole("status")).toHaveTextContent("Host 插件出错，启动回退了");
    first.unmount();
    render(<PluginFallbackToast onOpen={() => undefined} />);
    await waitFor(() => expect(window.localStorage.getItem("actspace.plugin-fallback-notified")).toBe("2026-11-29T13:30:21.965Z"));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("stays quiet about an approved-level fallback whose edit is resolved", async () => {
    const base = mockState();
    window.localStorage.removeItem("actspace.plugin-fallback-notified");
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState({ level: "approved", bundles: [], fallback: { ...base.fallback!, scope: "host" }, fallbackEdit: null })) });
    render(<PluginFallbackToast onOpen={() => undefined} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("stays quiet without a fallback", async () => {
    setupBridge({ "plugins.getBundles": vi.fn(async () => mockState({ fallback: null, level: "approved" })) });
    render(<PluginFallbackToast onOpen={() => undefined} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("status")).toBeNull();
  });
});
