import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { HostModelProgress, HostSetModelRequest } from "@actspace/shared";
import { HostConnectionsSettings } from "../components/settings/HostConnectionsSettings";
import { setupBridge } from "./helpers/bridge";

afterEach(() => cleanup());

const row = (name: string) => screen.getByRole("listitem", { name });

/** 手动控制 `hosts.setModel`：测试里自己发进度、自己决定什么时候返回。 */
function controlledSetModel() {
  const requests: HostSetModelRequest[] = [];
  let finish: (progress: HostModelProgress) => void = () => undefined;
  const setModel = vi.fn((request: HostSetModelRequest) => { requests.push(request); return new Promise<HostModelProgress>((resolve) => { finish = resolve; }); });
  const progress = (stage: HostModelProgress["stage"], state: HostModelProgress["state"], failure?: HostModelProgress["failure"]): HostModelProgress =>
    ({ requestId: requests.at(-1)!.requestId, stage, state, elapsedMs: [400, 1200, 0], ...(failure ? { failure } : {}) });
  return { setModel, requests, progress, finish: (value: HostModelProgress) => finish(value) };
}

async function openEditor(overrides: Parameters<typeof setupBridge>[0] = {}, server = "ubuntu-dev", button = "配置模型") {
  const user = userEvent.setup();
  const handle = setupBridge(overrides, "hands");
  render(<HostConnectionsSettings />);
  await screen.findByRole("listitem", { name: server });
  await user.click(within(row(server)).getByRole("button", { name: button }));
  await within(row(server)).findByRole("radiogroup", { name: "本机的模型连接" });
  return { user, handle };
}

describe("服务器行上的模型按钮", () => {
  it("手写「配置模型」，Agent 写「更换模型」，都在「移除」前面；离线的服务器没有", async () => {
    setupBridge({}, "hands");
    render(<HostConnectionsSettings />);
    await screen.findByRole("listitem", { name: "ubuntu-dev" });
    const hand = within(row("ubuntu-dev")).getAllByRole("button").map((button) => button.textContent);
    expect(hand.indexOf("配置模型")).toBeGreaterThan(-1);
    expect(hand.indexOf("配置模型")).toBeLessThan(hand.indexOf("移除"));
    expect(within(row("开发机 devbox")).getByRole("button", { name: "更换模型" })).toBeInTheDocument();
    expect(within(row("GPU 服务器")).queryByRole("button", { name: /模型/ })).not.toBeInTheDocument();
  });

  it("旧服务器（没有 capabilities.setModel）不显示按钮", async () => {
    const mock = setupBridge({}, "hands");
    const views = await mock.bridge.hosts.handList();
    mock.dispose?.();
    setupBridge({ "hosts.handList": async () => views.map((view) => ({ ...view, canSetModel: false })) }, "hands");
    render(<HostConnectionsSettings />);
    await screen.findByRole("listitem", { name: "ubuntu-dev" });
    expect(screen.queryByRole("button", { name: "配置模型" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "更换模型" })).not.toBeInTheDocument();
  });
});

describe("编辑区：用本机的", () => {
  it("列出本机连接：默认选中默认模型所在的连接，不能选的置灰并写原因，只有一个模型时直接写模型名", async () => {
    await openEditor();
    const region = within(screen.getByRole("region", { name: "ubuntu-dev 的模型" }));
    expect(region.getByRole("radio", { name: "DeepSeek" })).toBeChecked();
    expect(region.getByRole("combobox", { name: "DeepSeek 的模型" })).toHaveTextContent("DeepSeek Chat");
    expect(region.getByRole("radio", { name: "Kimi" })).not.toBeChecked();
    expect(region.queryByRole("combobox", { name: "Kimi 的模型" })).not.toBeInTheDocument();
    expect(region.getByText("Kimi K2")).toBeInTheDocument();
    expect(region.getByRole("radio", { name: "OpenAI 订阅" })).toBeDisabled();
    expect(region.getByText("订阅登录")).toBeInTheDocument();
    expect(region.getByRole("radio", { name: "内网网关" })).toBeDisabled();
    expect(region.getByText("服务器连不到")).toBeInTheDocument();
    expect(region.getByRole("button", { name: "应用" })).toBeEnabled();
    expect(region.queryByRole("button", { name: "移除模型" })).not.toBeInTheDocument();
  });

  it("点应用：交给 hosts.setModel 的只有连接和模型，没有 Key；三步依次走完后编辑区收起", async () => {
    const control = controlledSetModel();
    const { user, handle } = await openEditor({ "hosts.setModel": control.setModel });
    const region = () => screen.getByRole("region", { name: "ubuntu-dev 的模型" });
    await user.click(within(region()).getByRole("radio", { name: "Kimi" }));
    await user.click(within(region()).getByRole("button", { name: "应用" }));
    expect(control.requests[0]).toMatchObject({ hostId: "ubuntu-dev", source: { kind: "local", providerId: "kimi", connectionId: "mock-kimi", model: "kimi-k2" } });
    expect(JSON.stringify(control.requests[0])).not.toMatch(/key/i);
    const steps = within(region()).getByRole("list", { name: "修改步骤" });
    expect(within(steps).getByLabelText("写入配置：进行中")).toBeInTheDocument();
    expect(within(steps).getByLabelText("重启服务：等待中")).toBeInTheDocument();

    act(() => handle.emit("hostModelProgress", control.progress("restart", "running")));
    expect(within(steps).getByLabelText("写入配置：已完成")).toBeInTheDocument();
    expect(within(steps).getByLabelText("重启服务：进行中")).toBeInTheDocument();
    expect(within(row("ubuntu-dev")).getByText(/重启中/)).toBeInTheDocument();
    expect(within(row("ubuntu-dev")).getByRole("button", { name: "配置模型" })).toBeDisabled();

    await act(async () => { control.finish(control.progress("reconnect", "completed")); });
    await waitFor(() => expect(screen.queryByRole("region", { name: "ubuntu-dev 的模型" })).not.toBeInTheDocument());
  });
});

describe("编辑区：手动填", () => {
  it("四项填齐才能应用；接口选 Anthropic 才有「认证方式」", async () => {
    const control = controlledSetModel();
    const { user } = await openEditor({ "hosts.setModel": control.setModel });
    const region = () => within(screen.getByRole("region", { name: "ubuntu-dev 的模型" }));
    await user.click(region().getByRole("radio", { name: "手动填" }));
    expect(region().getByRole("button", { name: "应用" })).toBeDisabled();
    expect(region().queryByRole("combobox", { name: "认证方式" })).not.toBeInTheDocument();
    await user.type(region().getByLabelText("模型"), "deepseek-chat");
    await user.type(region().getByLabelText("Base URL"), "https://api.deepseek.com");
    expect(region().getByRole("button", { name: "应用" })).toBeDisabled();
    const key = region().getByLabelText("API Key");
    expect(key).toHaveAttribute("type", "password");
    await user.type(key, "sk-secret");
    expect(region().getByRole("button", { name: "应用" })).toBeEnabled();
    await user.click(region().getByRole("combobox", { name: "接口" }));
    await user.click(await screen.findByRole("option", { name: "Anthropic" }));
    expect(region().getByRole("combobox", { name: "认证方式" })).toHaveTextContent("x-api-key");
    await user.click(region().getByRole("button", { name: "应用" }));
    expect(control.requests[0]!.source).toEqual({ kind: "manual", type: "anthropic-messages", baseUrl: "https://api.deepseek.com", model: "deepseek-chat", key: "sk-secret", authScheme: "x-api-key" });
  });
});

describe("失败", () => {
  async function fail(failure: HostModelProgress["failure"], stage: HostModelProgress["stage"], state: HostModelProgress["state"] = "failed") {
    const control = controlledSetModel();
    const opened = await openEditor({ "hosts.setModel": control.setModel });
    const region = () => within(screen.getByRole("region", { name: "ubuntu-dev 的模型" }));
    await opened.user.click(region().getByRole("button", { name: "应用" }));
    await act(async () => { control.finish(control.progress(stage, state, failure)); });
    return { ...opened, region, control };
  }

  it("服务器忙：停在写入配置，「重试」重新发同一个请求，「返回修改」回到编辑", async () => {
    const { user, region, control } = await fail({ code: "busy" }, "write");
    expect(region().getByRole("alert")).toHaveTextContent("服务器上有任务在运行，空闲后再试。");
    expect(region().getByLabelText("写入配置：失败")).toBeInTheDocument();
    await user.click(region().getByRole("button", { name: "重试" }));
    expect(control.setModel).toHaveBeenCalledTimes(2);
    expect(control.requests[1]!.source).toEqual(control.requests[0]!.source);
    await act(async () => { control.finish(control.progress("write", "failed", { code: "busy" })); });
    await user.click(region().getByRole("button", { name: "返回修改" }));
    expect(region().getByRole("radio", { name: "DeepSeek" })).toBeChecked();
    expect(region().getByRole("button", { name: "应用" })).toBeInTheDocument();
  });

  it("服务器拒绝：写出原因，只有「返回修改」", async () => {
    const { region } = await fail({ code: "rejected", message: "baseUrl must be an https URL" }, "write");
    expect(region().getByRole("alert")).toHaveTextContent("服务器拒绝了这个配置：baseUrl must be an https URL");
    expect(region().getByRole("button", { name: "返回修改" })).toBeInTheDocument();
    expect(region().queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
  });

  it("60 秒没重新连上：停在重新连接，按钮是「重新连接」，走 hosts.reconnect，连上就完成", async () => {
    const reconnect = vi.fn(async () => undefined);
    const control = controlledSetModel();
    const { user } = await openEditor({ "hosts.setModel": control.setModel, "hosts.reconnect": reconnect });
    const region = () => within(screen.getByRole("region", { name: "ubuntu-dev 的模型" }));
    await user.click(region().getByRole("button", { name: "应用" }));
    await act(async () => { control.finish(control.progress("reconnect", "failed", { code: "not-reconnected" })); });
    expect(region().getByRole("alert")).toHaveTextContent("服务器没有重新连上。");
    expect(region().getByLabelText("重新连接：失败")).toBeInTheDocument();
    await user.click(region().getByRole("button", { name: "重新连接" }));
    expect(reconnect).toHaveBeenCalledWith("conn-ubuntu");
    await waitFor(() => expect(screen.queryByRole("region", { name: "ubuntu-dev 的模型" })).not.toBeInTheDocument());
  });

  it("不在 systemd 下：配置已写入，停在重启服务，「完成」收起编辑区", async () => {
    const { user, region } = await fail(undefined, "restart", "manual");
    expect(region().getByRole("status")).toHaveTextContent("配置已写入，需要在服务器上手动重启。");
    expect(region().getByLabelText("写入配置：已完成")).toBeInTheDocument();
    await user.click(region().getByRole("button", { name: "完成" }));
    expect(screen.queryByRole("region", { name: "ubuntu-dev 的模型" })).not.toBeInTheDocument();
  });

  it("其他失败写固定的话，带「重试」和「返回修改」", async () => {
    const { region } = await fail({ code: "error", message: "写入失败，请重试。" }, "write");
    expect(region().getByRole("alert")).toHaveTextContent("写入失败，请重试。");
    expect(region().getByRole("button", { name: "重试" })).toBeInTheDocument();
    expect(region().getByRole("button", { name: "返回修改" })).toBeInTheDocument();
  });
});

describe("移除模型", () => {
  it("Agent 才有「移除模型」，先出红色确认条，确认后以 source: null 走三步", async () => {
    const control = controlledSetModel();
    const { user } = await openEditor({ "hosts.setModel": control.setModel }, "开发机 devbox", "更换模型");
    const region = () => within(screen.getByRole("region", { name: "开发机 devbox 的模型" }));
    expect(region().getByRole("button", { name: "更换" })).toBeInTheDocument();
    await user.click(region().getByRole("button", { name: "移除模型" }));
    expect(region().getByRole("alert")).toHaveTextContent("移除 deepseek-chat，开发机 devbox 回到「手」");
    await user.click(region().getByRole("button", { name: "取消" }));
    expect(region().getByRole("button", { name: "更换" })).toBeInTheDocument();
    await user.click(region().getByRole("button", { name: "移除模型" }));
    await user.click(region().getByRole("button", { name: "移除" }));
    expect(control.requests[0]).toMatchObject({ hostId: "devbox", source: null });
    expect(region().getByRole("list", { name: "修改步骤" })).toBeInTheDocument();
  });
  it("确认条写服务当前的默认绑定，不是手视图列表的第一项；没有读到默认绑定时不写模型名", async () => {
    const mock = setupBridge({}, "hands");
    const views = await mock.bridge.hosts.handList();
    mock.dispose?.();
    const flashFirst = views.map((view) => (view.hostId === "devbox" ? { ...view, firstModel: "Flash" } : view));
    const describeWith = (defaultModel: string) => async ({ method }: { method: string }) => {
      if (method !== "host.describe") throw new Error(`unexpected ${method}`);
      return { state: "connected", workspaces: [], models: [{ id: "m-flash", name: "Flash" }, { id: "m-pro", name: "Pro" }], defaultModel, role: "agent" };
    };
    const { user } = await openEditor({ "hosts.handList": async () => flashFirst, "hosts.call": describeWith("m-pro") }, "开发机 devbox", "更换模型");
    const region = () => within(screen.getByRole("region", { name: "开发机 devbox 的模型" }));
    await user.click(region().getByRole("button", { name: "移除模型" }));
    await waitFor(() => expect(region().getByRole("alert")).toHaveTextContent("移除 Pro，开发机 devbox 回到「手」。只清除默认绑定，模型连接和凭据保留。"));
    expect(region().getByRole("alert")).not.toHaveTextContent("Flash");
  });
});
