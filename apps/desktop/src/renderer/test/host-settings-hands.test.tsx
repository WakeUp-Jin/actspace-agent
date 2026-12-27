import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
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
    expect(hand.getByText("直连")).toBeInTheDocument();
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
    // 清单下面不写脚注：展开区里只有工具清单。
    expect(region.children).toHaveLength(1);
    expect(region).not.toHaveTextContent("工具清单由服务器决定");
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

  it("断线时隐藏已展开的旧工具清单，重连后恢复展开状态", async () => {
    const user = userEvent.setup();
    const handle = await renderPage();
    const target = within(row("ubuntu-dev"));
    await user.click(target.getByRole("button", { name: /14 个工具/ }));
    expect(target.getByRole("list", { name: "工具清单" })).toBeInTheDocument();
    const connected = handle.db.hosts;
    act(() => handle.emit("hostsChanged", connected.map(host =>
      host.id === "conn-ubuntu" ? { ...host, state: "offline" as const } : host)));
    expect(target.getByText(/离线/)).toBeInTheDocument();
    expect(target.queryByRole("list", { name: "工具清单" })).not.toBeInTheDocument();
    expect(target.queryByRole("button", { name: /14 个工具/ })).not.toBeInTheDocument();
    act(() => handle.emit("hostsChanged", connected));
    expect(target.getByRole("button", { name: /14 个工具/ })).toHaveAttribute("aria-expanded", "true");
    expect(target.getByRole("list", { name: "工具清单" })).toBeInTheDocument();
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

  it("移除先在行下出一行确认（取消 / 移除），确认后才走 hosts.remove", async () => {
    const user = userEvent.setup();
    const remove = vi.fn(async () => undefined);
    await renderPage({ "hosts.remove": remove });
    const target = within(row("开发机 devbox"));
    await user.click(target.getByRole("button", { name: "移除" }));
    const confirm = screen.getByRole("alert");
    expect(confirm).toHaveTextContent("移除 开发机 devbox");
    expect(remove).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(target.getByRole("button", { name: "移除" }));
    await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "移除" }));
    expect(remove).toHaveBeenCalledWith("conn-devbox");
  });
});

describe("添加服务器", () => {
  it("有服务器时有「服务器」组标题；没有服务器时页面直接是「添加服务器」，没有空的「服务器」组", async () => {
    await renderPage();
    expect(screen.getByRole("heading", { name: "服务器" })).toBeInTheDocument();
    cleanup();
    setupBridge({ "hosts.list": async () => [], "events.hostsChanged": () => () => {} } as never);
    render(<HostConnectionsSettings />);
    expect(await screen.findByLabelText("连接码")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "添加服务器" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "服务器" })).not.toBeInTheDocument();
  });

  it("本机 SSH 主机晚于面板挂载才读到：下拉选中第一台，部署命令带上它的别名", async () => {
    let resolve: (value: { alias: string; hostName: string | null }[]) => void = () => {};
    setupBridge({
      "hosts.list": async () => [], "events.hostsChanged": () => () => {},
      "hosts.sshHosts": () => new Promise((done) => { resolve = done; }),
    } as never);
    render(<HostConnectionsSettings />);
    await screen.findByLabelText("连接码");
    expect(screen.getByRole("textbox", { name: "SSH 主机" })).toHaveValue("");
    await act(async () => { resolve([{ alias: "EV", hostName: "115.159.41.52" }, { alias: "EV2", hostName: "43.142.183.224" }]); });
    expect(await screen.findByRole("combobox", { name: "服务器" })).toHaveTextContent("EV — 115.159.41.52");
    expect(screen.getByText("pnpm deploy:dev:agent EV")).toBeInTheDocument();
  });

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
    // 列表里已连接的服务器副行也写「已连接」，这里只要「添加服务器」表单里的那一个。
    const resultHeading = (await screen.findAllByText("已连接")).find((node) => node.closest("form"))!;
    const result = within(resultHeading.closest("div")!.parentElement!);
    expect(result.getByText("192.168.1.20")).toBeInTheDocument();
    expect(result.getByText("手")).toBeInTheDocument();
    expect(result.getByText("9 个工具")).toBeInTheDocument();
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

  it("直连停在第一步失败：提示端口可能没放行，连接方式自动切到「走 SSH」并预选同地址主机，带取消 / 重试，重试用同一个码带 sshAlias", async () => {
    const user = userEvent.setup();
    const PORT_FAIL_CODE = "actspace://115.159.41.52:7788/K7QD-M2XP";
    let attempts = 0;
    const addByCode = vi.fn(async ({ requestId }: { requestId?: string }) => {
      attempts += 1;
      if (attempts === 1) {
        handle.emit("hostPairingProgress", { requestId: requestId!, stage: "connect", state: "failed", elapsedMs: [0, 0, 0, 0] });
        throw new Error("connect ECONNREFUSED");
      }
      return { id: "c9", hostId: "h9", name: "EV", endpoint: { kind: "ssh", alias: "EV", port: 7788 }, state: "connected" };
    });
    const handle = await renderPage({ "hosts.addByCode": addByCode });
    await user.click(screen.getByRole("button", { name: "添加服务器" }));
    await user.type(screen.getByLabelText("连接码"), PORT_FAIL_CODE);
    await user.click(screen.getByRole("button", { name: "连接" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("连不上 115.159.41.52:7788，端口可能没放行");
    expect(screen.getByRole("radio", { name: /走 SSH/ })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "SSH 主机" })).toHaveTextContent("EV — 115.159.41.52");
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(addByCode).toHaveBeenLastCalledWith({ code: PORT_FAIL_CODE, requestId: expect.any(String), sshAlias: "EV" }));
  });

  it("本机没有 SSH 主机时，直连失败不切换连接方式，只留重试", async () => {
    const user = userEvent.setup();
    const handle = await renderPage({
      "hosts.sshHosts": async () => [],
      "hosts.addByCode": async ({ requestId }: { requestId?: string }) => {
        handle.emit("hostPairingProgress", { requestId: requestId!, stage: "connect", state: "failed", elapsedMs: [0, 0, 0, 0] });
        throw new Error("connect ECONNREFUSED");
      },
    });
    await user.click(screen.getByRole("button", { name: "添加服务器" }));
    await user.type(screen.getByLabelText("连接码"), CODE);
    await user.click(screen.getByRole("button", { name: "连接" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("连不上 192.168.1.20:7788，端口可能没放行");
    expect(screen.getByRole("radio", { name: /^直连/ })).toBeChecked();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  it("连接码在配对认证阶段失败：提示码已经用掉，带「在服务器上运行」命令和「重新粘贴」", async () => {
    const user = userEvent.setup();
    const handle = await renderPage({ "hosts.addByCode": async ({ requestId }: { requestId?: string }) => {
      handle.emit("hostPairingProgress", { requestId: requestId!, stage: "authenticate", state: "failed", elapsedMs: [10, 0, 0, 0] });
      throw new Error("Pairing code expired");
    } });
    await user.click(screen.getByRole("button", { name: "添加服务器" }));
    await user.type(screen.getByLabelText("连接码"), CODE);
    await user.click(screen.getByRole("button", { name: "连接" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("这个连接码已经用掉了，请在服务器上重新生成。");
    expect(screen.getByText("actspace-agent pair")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重新粘贴" }));
    expect(screen.getByLabelText("连接码")).toHaveValue("");
  });

  it("连接失败（非 connect / authenticate 阶段）显示可读原因", async () => {
    const user = userEvent.setup();
    let requestId = "";
    const handle = await renderPage({ "hosts.addByCode": (input: { requestId?: string }) => { requestId = input.requestId!; return new Promise(() => {}); } });
    await user.click(screen.getByRole("button", { name: "添加服务器" }));
    await user.type(screen.getByLabelText("连接码"), CODE);
    await user.click(screen.getByRole("button", { name: "连接" }));
    act(() => handle.emit("hostPairingProgress", { requestId, stage: "verify", state: "failed", error: "Pairing code expired", elapsedMs: [1, 1, 1, 1] }));
    expect(await screen.findByRole("alert")).toHaveTextContent("配对码无效或已过期");
  });
});
