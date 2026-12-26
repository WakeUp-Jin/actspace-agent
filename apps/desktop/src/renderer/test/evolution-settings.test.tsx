import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EvolutionSettings } from "../components/settings/evolution/EvolutionSettings";
import { SettingsSaveNoticeProvider } from "../components/settings/SettingsPrimitives";
import type { MockEvaluationOptions } from "../mock/harness-evaluation-fixture";
import { mockHarnessEvolution } from "../mock/harness-evolution-fixture";
import { setupBridge } from "./helpers/bridge";

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const user = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

// 一眼能看出是假的值。
const FAKE_ID = "ak-FAKE-0000000000";
const FAKE_SECRET = "as-FAKE-0000000000";
const FAKE_ID_MASKED = "ak-F…0000";

function install(evaluation: MockEvaluationOptions = {}) {
  const base = mockHarnessEvolution({ evaluation });
  const spies = {
    setSettings: vi.fn(base["harnessEvolution.setSettings"]),
    checkEnvironment: vi.fn(base["harnessEvolution.checkEnvironment"]),
    install: vi.fn(base["harnessEvolution.installHarbor"]),
    connect: vi.fn(base["harnessEvolution.connectEvaluationProvider"]),
    disconnect: vi.fn(base["harnessEvolution.disconnectEvaluationProvider"]),
  };
  setupBridge({
    "harnessEvolution.getSettings": base["harnessEvolution.getSettings"],
    "harnessEvolution.setSettings": spies.setSettings,
    "harnessEvolution.checkEnvironment": spies.checkEnvironment,
    "harnessEvolution.installHarbor": spies.install,
    "harnessEvolution.connectEvaluationProvider": spies.connect,
    "harnessEvolution.disconnectEvaluationProvider": spies.disconnect,
  });
  return spies;
}

async function renderSettings() {
  render(<SettingsSaveNoticeProvider><EvolutionSettings /></SettingsSaveNoticeProvider>);
  await screen.findByRole("radiogroup", { name: "评估环境" });
}

const card = (name: string) => screen.getByRole("radio", { name });

async function fillModal(u: ReturnType<typeof user>, dialog: HTMLElement, id = FAKE_ID) {
  await u.type(within(dialog).getByLabelText("Modal Token ID"), id);
  await u.type(within(dialog).getByLabelText("Modal Token Secret"), FAKE_SECRET);
}

describe("设置 › 自进化", () => {
  it("三组都在；自动运行关着时「运行时间」不可用；改次数会保存", async () => {
    const spies = install();
    const u = user();
    await renderSettings();
    expect(screen.getByRole("heading", { name: "定时运行" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "评估环境" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "评估" })).toBeInTheDocument();
    expect(screen.getByLabelText("运行时间")).toBeEnabled();
    await u.click(screen.getByRole("switch", { name: "每天自动运行" }));
    expect(spies.setSettings).toHaveBeenLastCalledWith({ schedule: { enabled: false } });
    expect(await screen.findByLabelText("运行时间")).toBeDisabled();
    await u.click(screen.getByRole("button", { name: "每道题做几次增大" }));
    expect(spies.setSettings).toHaveBeenLastCalledWith({ evaluation: { trialsPerTask: 3 } });
  });

  it("三行是单选组：点本机 Docker 选中本机；点没连接的 Modal 不保存，打开连接弹窗", async () => {
    const spies = install({ connected: "daytona" });
    const u = user();
    await renderSettings();
    expect(within(screen.getByRole("radiogroup", { name: "评估环境" })).getAllByRole("radio")).toHaveLength(3);
    expect(card("本机 Docker")).toHaveAttribute("aria-checked", "true");

    await u.click(card("Daytona"));
    expect(spies.setSettings).toHaveBeenLastCalledWith({ evaluation: { place: "daytona" } });
    expect(await screen.findByRole("radio", { name: "Daytona", checked: true })).toBeInTheDocument();
    await u.click(card("本机 Docker"));
    expect(spies.setSettings).toHaveBeenLastCalledWith({ evaluation: { place: "local" } });

    const calls = spies.setSettings.mock.calls.length;
    await u.click(card("Modal"));
    expect(spies.setSettings.mock.calls).toHaveLength(calls);
    expect(await screen.findByRole("dialog", { name: "Modal" })).toBeInTheDocument();
  });

  it("方向键只移动焦点：不选中、不弹窗，三行绕一圈", async () => {
    const spies = install();
    const u = user();
    await renderSettings();
    act(() => card("本机 Docker").focus());
    expect(card("本机 Docker")).toHaveFocus();
    await u.keyboard("{ArrowRight}");
    expect(card("Modal")).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(spies.setSettings).not.toHaveBeenCalled();
    await u.keyboard("{ArrowRight}");
    expect(card("Daytona")).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(spies.setSettings).not.toHaveBeenCalled();
    await u.keyboard("{ArrowRight}");
    expect(card("本机 Docker")).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(spies.setSettings).not.toHaveBeenCalled();
  });

  it("焦点在没连接的 Modal 那一行上按 Enter：打开连接弹窗", async () => {
    install();
    const u = user();
    await renderSettings();
    act(() => card("本机 Docker").focus());
    await u.keyboard("{ArrowRight}");
    expect(card("Modal")).toHaveFocus();
    await u.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "Modal" })).toBeInTheDocument();
  });

  it("Modal 已连接：方向键移到 Modal 不保存，按空格才选中", async () => {
    const spies = install({ connected: "modal" });
    const u = user();
    await renderSettings();
    act(() => card("本机 Docker").focus());
    await u.keyboard("{ArrowRight}");
    expect(card("Modal")).toHaveFocus();
    expect(spies.setSettings).not.toHaveBeenCalled();
    await u.keyboard(" ");
    expect(spies.setSettings).toHaveBeenLastCalledWith({ evaluation: { place: "modal" } });
  });

  it("Daytona 的 API 地址不是 http(s) 开头：弹窗里提示，不安装、不连接，弹窗不关", async () => {
    const spies = install();
    const u = user();
    await renderSettings();
    await u.click(screen.getByRole("button", { name: "连接 Daytona" }));
    const dialog = await screen.findByRole("dialog", { name: "Daytona" });
    await u.type(within(dialog).getByLabelText("Daytona API Key"), "dtn_fake_000000000");
    await u.click(within(dialog).getByRole("button", { name: "高级设置" }));
    await u.type(within(dialog).getByLabelText("Daytona API 地址"), "ftp://x");
    await u.click(within(dialog).getByRole("button", { name: "连接" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("API 地址要以 http:// 或 https:// 开头。");
    expect(spies.install).not.toHaveBeenCalled();
    expect(spies.connect).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Daytona" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Daytona API 地址")).toHaveValue("ftp://x");
    expect(within(dialog).getByRole("button", { name: "连接" })).toBeEnabled();
  });

  it("Docker 没运行：红字加「重新检查 Docker」，点了再检查一次", async () => {
    const spies = install({ docker: "down" });
    const u = user();
    await renderSettings();
    expect(within(card("本机 Docker")).getByText("Docker 没有运行")).toBeInTheDocument();
    const before = spies.checkEnvironment.mock.calls.length;
    await u.click(screen.getByRole("button", { name: "重新检查 Docker" }));
    expect(spies.checkEnvironment.mock.calls.length).toBe(before + 1);
    expect(spies.setSettings).not.toHaveBeenCalled();
  });

  it("Harbor 没装：行上有「安装」按钮；没连接的云端「连接」不可用，点那一行不开弹窗", async () => {
    install({ harbor: "none" });
    const u = user();
    await renderSettings();
    expect(screen.getByText("Harbor")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "安装" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "连接 Modal" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "连接 Daytona" })).toBeDisabled();
    await u.click(card("Modal"));
    expect(screen.queryByRole("dialog")).toBeNull();
    // 本机 Docker 不受影响。
    expect(card("本机 Docker")).toHaveAttribute("aria-checked", "true");
  });

  it("点「安装」：不带代理地址；先是「正在安装…」，轮询到装好后显示「已安装 0.20.0」，「连接」变可用", async () => {
    const spies = install({ harbor: "none" });
    const u = user();
    await renderSettings();
    await u.click(screen.getByRole("button", { name: "安装" }));
    expect(spies.install).toHaveBeenCalledWith({});
    expect(await screen.findByText("正在安装…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "安装" })).toBeNull();
    expect(screen.getByRole("button", { name: "连接 Modal" })).toBeDisabled();

    await advance(3100);
    expect(await screen.findByText("已安装 0.20.0")).toBeInTheDocument();
    expect(screen.queryByText("正在安装…")).toBeNull();
    expect(screen.getByRole("button", { name: "连接 Modal" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "安装" })).toBeNull();
  });

  it("展开「高级设置」填代理地址再点「安装」：请求里带这个地址", async () => {
    const spies = install({ harbor: "none" });
    const u = user();
    await renderSettings();
    expect(screen.queryByLabelText("代理地址")).toBeNull();
    const toggle = screen.getByRole("button", { name: "高级设置" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await u.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const input = screen.getByLabelText("代理地址");
    expect(input).toHaveAttribute("placeholder", "http://127.0.0.1:7890");
    await u.type(input, "http://127.0.0.1:7897");
    await u.click(screen.getByRole("button", { name: "安装" }));
    expect(spies.install).toHaveBeenCalledWith({ proxyUrl: "http://127.0.0.1:7897" });
  });

  it("代理地址不是 http(s) 开头：行下面红字，不发请求；改动输入后红字消失", async () => {
    const spies = install({ harbor: "none" });
    const u = user();
    await renderSettings();
    await u.click(screen.getByRole("button", { name: "高级设置" }));
    await u.type(screen.getByLabelText("代理地址"), "ftp://x");
    await u.click(screen.getByRole("button", { name: "安装" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("代理地址要以 http:// 或 https:// 开头。");
    expect(spies.install).not.toHaveBeenCalled();
    await u.type(screen.getByLabelText("代理地址"), "s");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("安装失败：行下面「安装失败：」加原因，按钮是「重新安装」", async () => {
    install({ harbor: "none", install: "fail" });
    const u = user();
    await renderSettings();
    await u.click(screen.getByRole("button", { name: "安装" }));
    await advance(3100);
    expect(await screen.findByRole("button", { name: "重新安装" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("安装失败：error: Failed to fetch: `https://pypi.org/simple/modal/` Connection refused");
  });

  it("起始就是失败：显示原因和「重新安装」；是旧清单：显示「更新」；不可用：淡色文字没有按钮", async () => {
    install({ harbor: "failed" });
    await renderSettings();
    expect(screen.getByRole("alert")).toHaveTextContent("安装失败：");
    expect(screen.getByRole("button", { name: "重新安装" })).toBeInTheDocument();
    cleanup();

    install({ harbor: "outdated" });
    await renderSettings();
    expect(screen.getByRole("button", { name: "更新" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "连接 Modal" })).toBeDisabled();
    cleanup();

    install({ harbor: "unavailable" });
    await renderSettings();
    expect(screen.getByText("不可用")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(安装|更新|重新安装)$/ })).toBeNull();
    expect(screen.getByRole("button", { name: "连接 Modal" })).toBeDisabled();
  });

  it("安装请求被拒绝（正在评估）：用底部提示显示原因，按钮还在", async () => {
    const spies = install({ harbor: "none" });
    spies.install.mockResolvedValueOnce({ ok: false, reason: "busy", message: "正在评估，结束后再试。" });
    const u = user();
    await renderSettings();
    await u.click(screen.getByRole("button", { name: "安装" }));
    expect(await screen.findByText("正在评估，结束后再试。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "安装" })).toBeEnabled();
  });

  it("连接 Modal：提交后直接验证，没有安装那一步；成功后弹窗关掉，那一行显示遮盖过的 Key 并被选中", async () => {
    const spies = install();
    const u = user();
    await renderSettings();
    expect(screen.getByText("已安装 0.20.0")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "连接 Modal" }));
    const dialog = await screen.findByRole("dialog", { name: "Modal" });
    expect(within(dialog).getByText("评估时，模型的 API Key 会发送至 Modal")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "连接" })).toBeDisabled();
    await fillModal(u, dialog);
    await u.click(within(dialog).getByRole("button", { name: "连接" }));

    expect(spies.install).not.toHaveBeenCalled();
    expect(spies.connect).toHaveBeenCalledWith({ provider: "modal", tokenId: FAKE_ID, tokenSecret: FAKE_SECRET });
    expect(within(dialog).getByText("正在验证 Token…")).toBeInTheDocument();
    expect(within(dialog).queryByText(/正在安装/)).toBeNull();
    expect(within(dialog).getByRole("button", { name: "连接中…" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "取消" })).toBeDisabled();
    await advance(1100);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(card("Modal")).getByText(FAKE_ID_MASKED)).toBeInTheDocument();
    expect(card("Modal")).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByText(FAKE_ID)).toBeNull();
    expect(screen.queryByText(FAKE_SECRET)).toBeNull();
    expect(await screen.findByText("已连接")).toBeInTheDocument();
  });

  it("Key 被拒绝：显示返回的话，弹窗不关，输入还在", async () => {
    const spies = install();
    const u = user();
    await renderSettings();
    await u.click(screen.getByRole("button", { name: "连接 Modal" }));
    const dialog = await screen.findByRole("dialog", { name: "Modal" });
    await fillModal(u, dialog, "bad-FAKE-0000000000");
    await u.click(within(dialog).getByRole("button", { name: "连接" }));
    await advance(1100);
    expect(spies.connect).toHaveBeenCalledTimes(1);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Modal 没有接受这个 Token。");
    expect(screen.getByRole("dialog", { name: "Modal" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Modal Token ID")).toHaveValue("bad-FAKE-0000000000");
    // 弹窗开着时背后的页面是 aria-hidden，按隐藏元素查。
    expect(screen.getByRole("radio", { name: "本机 Docker", hidden: true })).toHaveAttribute("aria-checked", "true");
  });

  it("已连接的 Daytona：弹窗里有「断开服务」，点两次才断开，那一行回到「连接」", async () => {
    const spies = install({ connected: "daytona" });
    const u = user();
    await renderSettings();
    await u.click(screen.getByRole("button", { name: "管理 Daytona" }));
    const dialog = await screen.findByRole("dialog", { name: "Daytona" });
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeDisabled();
    await u.click(within(dialog).getByRole("button", { name: "断开服务" }));
    expect(spies.disconnect).not.toHaveBeenCalled();
    await u.click(within(dialog).getByRole("button", { name: "再点一次，清除配置" }));
    expect(spies.disconnect).toHaveBeenCalledWith({ provider: "daytona" });
    await advance(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "连接 Daytona" })).toBeInTheDocument();
  });

  it("数据集：添加、移除；「每个 Agent 自己的题」那一行没有移除按钮", async () => {
    const spies = install();
    const u = user();
    await renderSettings();
    expect(screen.getByText("每个 Agent 自己的题")).toBeInTheDocument();
    expect(screen.getByText("始终包含")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^移除数据集/ })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "移除数据集 每个 Agent 自己的题" })).toBeNull();

    await u.click(screen.getByRole("button", { name: "添加数据集" }));
    await u.type(screen.getByLabelText("数据集名字或本机目录"), "/data/my-tasks");
    await u.click(screen.getByRole("button", { name: "添加" }));
    expect(spies.setSettings).toHaveBeenLastCalledWith({ evaluation: { datasets: [{ kind: "registry", name: "terminal-bench-sample@2.0" }, { kind: "directory", path: "/data/my-tasks" }] } });
    expect(await screen.findByRole("button", { name: "移除数据集 /data/my-tasks" })).toBeInTheDocument();

    await u.click(screen.getByRole("button", { name: "移除数据集 terminal-bench-sample@2.0" }));
    expect(spies.setSettings).toHaveBeenLastCalledWith({ evaluation: { datasets: [{ kind: "directory", path: "/data/my-tasks" }] } });
  });
});
