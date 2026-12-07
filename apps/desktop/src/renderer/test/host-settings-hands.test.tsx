import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HostConnectionsSettings } from "../components/settings/HostConnectionsSettings";
import { setupBridge } from "./helpers/bridge";

afterEach(() => cleanup());

const CODE = "actspace://192.168.1.20:7788/K7QD-M2XP";

async function renderPage(overrides: Parameters<typeof setupBridge>[0] = {}, scenario: Parameters<typeof setupBridge>[1] = "hands") {
  const handle = setupBridge(overrides, scenario);
  render(<HostConnectionsSettings />);
  await screen.findByRole("listitem", { name: "ubuntu-dev" });
  return handle;
}

const row = (name: string) => screen.getByRole("listitem", { name });

describe("Agent 服务器列表", () => {
  it("一个列表里同时有手和完整 Agent，副行带地址、状态和工具数 / 模型", async () => {
    await renderPage();
    const hand = within(row("ubuntu-dev"));
    expect(hand.getByText("手")).toBeInTheDocument();
    expect(hand.getByText("192.168.1.20:7788")).toBeInTheDocument();
    expect(hand.getByText(/已连接/)).toBeInTheDocument();
    expect(hand.getByRole("button", { name: /14 个工具/ })).toBeInTheDocument();
    const agent = within(row("开发机 devbox"));
    expect(agent.getByText("Agent")).toBeInTheDocument();
    expect(agent.getByText(/deepseek-chat 等 2 个模型/)).toBeInTheDocument();
  });

  it("工具清单默认收起，点工具数展开，名字是服务器上的原名，不可用的工具带标记", async () => {
    const user = userEvent.setup();
    await renderPage();
    const toggle = within(row("ubuntu-dev")).getByRole("button", { name: /14 个工具/ });
    // 收起的区域带 hidden，可访问名字为空，按 aria-controls 取。
    const region = document.getElementById(toggle.getAttribute("aria-controls") ?? "")!;
    expect(region).toHaveAttribute("hidden");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(region).not.toHaveAttribute("hidden");
    const list = within(screen.getByRole("region", { name: "ubuntu-dev 的工具清单" })).getByRole("list", { name: "工具清单" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(14);
    expect(within(list).getByText("read_file")).toBeInTheDocument();
    expect(within(list).getByText("不可用")).toBeInTheDocument();
    expect(screen.getByText("工具清单由服务器决定。命令在服务器的沙箱里执行，是否允许在这台电脑上审批。")).toBeInTheDocument();
    await user.click(toggle);
    expect(region).toHaveAttribute("hidden");
  });

  it("手的开关是「给本机会话使用」，Agent 的是「同时当作手」，都经 hosts.setHandEnabled", async () => {
    const user = userEvent.setup();
    const setHandEnabled = vi.fn(async () => undefined);
    await renderPage({ "hosts.setHandEnabled": setHandEnabled });
    const handSwitch = within(row("ubuntu-dev")).getByRole("switch", { name: "给本机会话使用" });
    expect(handSwitch).toBeChecked();
    await user.click(handSwitch);
    expect(setHandEnabled).toHaveBeenCalledWith({ connectionId: "conn-ubuntu", enabled: false });
    const agentSwitch = within(row("开发机 devbox")).getByRole("switch", { name: "同时当作手" });
    expect(agentSwitch).not.toBeChecked();
    await user.click(agentSwitch);
    expect(setHandEnabled).toHaveBeenLastCalledWith({ connectionId: "conn-devbox", enabled: true });
  });

  it("离线的服务器没有开关，有「重新连接」，点了走 hosts.reconnect", async () => {
    const user = userEvent.setup();
    const reconnect = vi.fn(async () => undefined);
    await renderPage({ "hosts.reconnect": reconnect });
    const offline = within(row("GPU 服务器"));
    expect(offline.queryByRole("switch")).not.toBeInTheDocument();
    expect(offline.getByText(/离线/)).toBeInTheDocument();
    await user.click(offline.getByRole("button", { name: "重新连接" }));
    expect(reconnect).toHaveBeenCalledWith("conn-gpu");
    expect(within(row("ubuntu-dev")).queryByRole("button", { name: "重新连接" })).not.toBeInTheDocument();
  });

  it("移除走 hosts.remove", async () => {
    const user = userEvent.setup();
    const remove = vi.fn(async () => undefined);
    await renderPage({ "hosts.remove": remove });
    await user.click(within(row("开发机 devbox")).getByRole("button", { name: "移除" }));
    expect(remove).toHaveBeenCalledWith("conn-devbox");
  });
});

describe("添加服务器", () => {
  it("粘贴连接码，实时显示解析出的地址，点连接后出结果行", async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(screen.getByRole("button", { name: "添加服务器" }));
    const connect = screen.getByRole("button", { name: "连接" });
    expect(connect).toBeDisabled();
    const input = screen.getByLabelText("连接码");
    await user.click(input);
    await user.paste(`  ${CODE}  `);
    expect(within(screen.getByLabelText("解析结果")).getByText("192.168.1.20:7788")).toBeInTheDocument();
    expect(connect).toBeEnabled();
    await user.click(connect);
    // mock 的 addByCode 把它当手加进来：结果行写主机名、角色和工具数，列表里也多一行。
    expect(await screen.findByText("已连接 192.168.1.20 · 手 · 9 个工具")).toBeInTheDocument();
    expect(screen.getByRole("listitem", { name: "192.168.1.20" })).toBeInTheDocument();
  });

  it("连接码整行（含前后空白）原样交给 hosts.addByCode", async () => {
    const user = userEvent.setup();
    const addByCode = vi.fn(async () => ({ id: "c", hostId: "h", name: "n", endpoint: { kind: "wss", url: "ws://x/host" }, state: "connected" }));
    await renderPage({ "hosts.addByCode": addByCode } as never);
    await user.click(screen.getByRole("button", { name: "添加服务器" }));
    await user.click(screen.getByLabelText("连接码"));
    await user.paste(`$ actspace-host pair\n${CODE}\n`);
    await user.click(screen.getByRole("button", { name: "连接" }));
    await waitFor(() => expect(addByCode).toHaveBeenCalledWith({ code: CODE, requestId: expect.any(String) }));
  });

  it("格式不对的连接码不显示地址，点连接提示「连接码无效」，空着不能点", async () => {
    const user = userEvent.setup();
    const addByCode = vi.fn();
    await renderPage({ "hosts.addByCode": addByCode } as never);
    await user.click(screen.getByRole("button", { name: "添加服务器" }));
    expect(screen.getByRole("button", { name: "连接" })).toBeDisabled();
    await user.type(screen.getByLabelText("连接码"), "actspace://nope");
    expect(screen.queryByLabelText("解析结果")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "连接" }));
    expect(screen.getByRole("alert")).toHaveTextContent("连接码无效");
    expect(addByCode).not.toHaveBeenCalled();
  });

  it("连接失败显示可读原因", async () => {
    const user = userEvent.setup();
    await renderPage({ "hosts.addByCode": async () => { throw new Error("Pairing code expired"); } });
    await user.click(screen.getByRole("button", { name: "添加服务器" }));
    await user.type(screen.getByLabelText("连接码"), CODE);
    await user.click(screen.getByRole("button", { name: "连接" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("配对码无效或已过期");
  });

  it("手动填写地址和 SSH 隧道仍走 hosts.add，并能回到连接码", async () => {
    const user = userEvent.setup();
    const add = vi.fn(async () => ({}));
    await renderPage({ "hosts.add": add } as never);
    await user.click(screen.getByRole("button", { name: "添加服务器" }));
    await user.click(screen.getByRole("button", { name: "通过 SSH 隧道" }));
    expect(screen.getByRole("combobox", { name: "连接方式" })).toHaveTextContent("SSH 隧道");
    await user.type(screen.getByLabelText("名称"), "云端");
    await user.type(screen.getByLabelText("SSH 配置别名"), "my-server");
    await user.type(screen.getByLabelText("一次性配对码"), "123456");
    await user.click(screen.getByRole("button", { name: "配对并连接" }));
    await waitFor(() => expect(add).toHaveBeenCalledWith({ name: "云端", endpoint: { kind: "ssh", alias: "my-server", port: 4317 }, code: "123456", requestId: expect.any(String) }));
    await user.click(screen.getByRole("button", { name: "使用连接码" }));
    expect(screen.getByLabelText("连接码")).toBeInTheDocument();
  });
});
