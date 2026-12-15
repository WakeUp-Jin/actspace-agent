import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AddServerPanel } from "../components/settings/hosts/AddServerPanel";
import { addressOverrideValid, connectionError, describeConnectionCode, extractConnectionCode } from "../components/settings/hosts/host-copy";
import { initialDraft, draftToSource, chosenModel } from "../components/settings/hosts/host-model-draft";
import { setupBridge } from "./helpers/bridge";

afterEach(() => cleanup());

const PRIVATE = "actspace://192.168.1.20:4317/K7QD-M2XP";
const PUBLIC = "actspace://115.159.41.52:4317/K7QD-M2XP";
const SSH = "actspace+ssh://EV:4317/K7QD-M2XP";

const connection = { id: "c", hostId: "h", name: "n", endpoint: { kind: "wss", url: "ws://x/rpc" }, state: "connected" };
const SSH_HOSTS = [
  { alias: "EV", hostName: "115.159.41.52" },
  { alias: "EV2", hostName: "43.142.183.224" },
  { alias: "my-vps", hostName: "203.0.113.8" },
];
async function paste(text: string, addByCode = vi.fn(async () => connection), sshHosts: typeof SSH_HOSTS = []) {
  const user = userEvent.setup();
  setupBridge({ "hosts.addByCode": addByCode } as never);
  render(<AddServerPanel onAdded={async () => undefined} viewOf={() => undefined} listError={null} sshHosts={sshHosts} />);
  await user.click(screen.getByLabelText("连接码"));
  await user.paste(text);
  return { user, addByCode, chips: () => screen.getByLabelText("解析结果") };
}

describe("粘贴连接码", () => {
  it("内网地址：地址后写「内网」，多一个「公网地址」输入框，占位是码里的主机；留空照样用码里的地址连", async () => {
    const { user, addByCode, chips } = await paste(PRIVATE);
    expect(chips()).toHaveTextContent("地址192.168.1.20:4317内网");
    expect(screen.getByLabelText("公网地址")).toHaveAttribute("placeholder", "192.168.1.20");
    await user.click(screen.getByRole("button", { name: "连接" }));
    await waitFor(() => expect(addByCode).toHaveBeenCalledWith({ code: PRIVATE, requestId: expect.any(String) }));
  });

  it("填了公网地址就把它作为「改用的地址」交给 addByCode；写得不对不能连", async () => {
    const { user, addByCode } = await paste(PRIVATE);
    const field = screen.getByLabelText("公网地址");
    await user.type(field, "bad host/x");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "连接" })).toBeDisabled();
    await user.clear(field);
    await user.type(field, "115.159.41.52");
    expect(screen.getByRole("button", { name: "连接" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "连接" }));
    await waitFor(() => expect(addByCode).toHaveBeenCalledWith({ code: PRIVATE, requestId: expect.any(String), address: "115.159.41.52" }));
  });

  it("格式不对的码：点连接显示「连接码无效」，不调 addByCode", async () => {
    const { user, addByCode } = await paste("not a code");
    await user.click(screen.getByRole("button", { name: "连接" }));
    expect(screen.getByRole("alert")).toHaveTextContent("连接码无效，请粘贴服务器上打印的以 actspace:// 或 actspace+ssh:// 开头的整行。");
    expect(addByCode).not.toHaveBeenCalled();
  });

  it("公网地址的码：没有内网标记，也没有「公网地址」输入框", async () => {
    const { chips } = await paste(PUBLIC);
    expect(chips()).toHaveTextContent("地址115.159.41.52:4317");
    expect(chips()).not.toHaveTextContent("内网");
    expect(screen.queryByLabelText("公网地址")).not.toBeInTheDocument();
  });

  it("SSH 码：显示「SSH 主机 别名:端口」，没有「公网地址」，连接方式默认走 SSH 并带上别名", async () => {
    const { user, addByCode, chips } = await paste(SSH);
    expect(within(chips()).getByText("EV:4317")).toBeInTheDocument();
    expect(chips()).toHaveTextContent("SSH 主机EV:4317");
    expect(screen.queryByLabelText("公网地址")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "连接" }));
    await waitFor(() => expect(addByCode).toHaveBeenCalledWith({ code: SSH, requestId: expect.any(String), sshAlias: "EV" }));
  });

  it("直连码默认「直连」，直连旁写要开的端口；SSH 码默认「走 SSH」，「直连」置灰", async () => {
    await paste(PUBLIC, undefined, SSH_HOSTS);
    expect(screen.getByRole("radio", { name: /^直连/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /^直连/ })).toHaveTextContent("需开 4317 端口");
    expect(screen.getByRole("radio", { name: /走 SSH/ })).toHaveTextContent("无需开端口");
    cleanup();
    await paste(SSH, undefined, SSH_HOSTS);
    expect(screen.getByRole("radio", { name: /走 SSH/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /^直连/ })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "SSH 主机" })).toHaveTextContent("EV");
  });

  it("直连码手动切「走 SSH」：预选主机地址和码里相同的那台，带 sshAlias 连接", async () => {
    const { user, addByCode } = await paste(PUBLIC, undefined, SSH_HOSTS);
    expect(screen.queryByRole("combobox", { name: "SSH 主机" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /走 SSH/ }));
    expect(screen.getByRole("combobox", { name: "SSH 主机" })).toHaveTextContent("EV — 115.159.41.52");
    expect(screen.getByRole("radio", { name: /走 SSH/ })).toHaveTextContent("经 EV");
    await user.click(screen.getByRole("button", { name: "连接" }));
    await waitFor(() => expect(addByCode).toHaveBeenCalledWith({ code: PUBLIC, requestId: expect.any(String), sshAlias: "EV" }));
  });

  it("直连码手动切「走 SSH」时没有地址相同的主机：选第一台", async () => {
    const { user } = await paste("actspace://198.51.100.9:4317/K7QD-M2XP", undefined, SSH_HOSTS);
    await user.click(screen.getByRole("radio", { name: /走 SSH/ }));
    expect(screen.getByRole("combobox", { name: "SSH 主机" })).toHaveTextContent("EV — 115.159.41.52");
  });

  it("内网地址的「公网地址」只在直连时出现，切到「走 SSH」就没有", async () => {
    const { user } = await paste(PRIVATE, undefined, SSH_HOSTS);
    expect(screen.getByLabelText("公网地址")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /走 SSH/ }));
    expect(screen.queryByLabelText("公网地址")).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /^直连/ }));
    expect(screen.getByLabelText("公网地址")).toBeInTheDocument();
  });
});

describe("host-copy 纯函数", () => {
  it("从终端输出里取出两种连接码", () => {
    expect(extractConnectionCode(`Direct:\n  ${PUBLIC}\nSSH tunnel:\n  ${SSH}\n`)).toBe(PUBLIC);
    expect(extractConnectionCode(`SSH tunnel:\n  ${SSH}\n`)).toBe(SSH);
  });

  it("describeConnectionCode：直连码带内网标记，SSH 码带别名，不对的是 null", () => {
    expect(describeConnectionCode(PRIVATE)).toEqual({ kind: "direct", address: "192.168.1.20:4317", host: "192.168.1.20", port: 4317, privateAddress: true });
    expect(describeConnectionCode("actspace://127.0.0.1:4317/K7QD-M2XP")).toMatchObject({ privateAddress: false });
    expect(describeConnectionCode("actspace://[fd00::1]:4317/K7QD-M2XP")).toMatchObject({ address: "[fd00::1]:4317", privateAddress: true });
    expect(describeConnectionCode(SSH)).toEqual({ kind: "ssh", alias: "EV", port: 4317 });
    expect(describeConnectionCode("actspace+ssh://-bad:4317/K7QD-M2XP")).toBeNull();
    expect(describeConnectionCode("hello")).toBeNull();
  });

  it("addressOverrideValid：空表示不改，其余要能换进码里；SSH 码不能改地址", () => {
    expect(addressOverrideValid(PRIVATE, "")).toBe(true);
    expect(addressOverrideValid(PRIVATE, "  ")).toBe(true);
    expect(addressOverrideValid(PRIVATE, "115.159.41.52")).toBe(true);
    expect(addressOverrideValid(PRIVATE, "agent.example.com")).toBe(true);
    expect(addressOverrideValid(PRIVATE, "bad host/x")).toBe(false);
    expect(addressOverrideValid(PRIVATE, "1.2.3.4:4317")).toBe(false);
    expect(addressOverrideValid(SSH, "1.2.3.4")).toBe(false);
  });

  it("本机缺少 SSH 客户端时不提示服务器地址错误", () => {
    expect(connectionError(new Error("System OpenSSH client not found"))).toContain("OpenSSH 客户端");
  });

  it("连接码无效的提示两种前缀都写", () => {
    expect(connectionError(new Error("Invalid connection code"))).toContain("actspace+ssh://");
  });
});

describe("模型草稿", () => {
  const sources = [
    { connectionId: "a", providerId: "kimi", templateId: "kimi", label: "Kimi", protocolLabel: "OpenAI Chat", models: [{ id: "k1", label: "K1" }], defaultModel: null, selectable: true, reason: null },
    { connectionId: "b", providerId: "deepseek", templateId: "deepseek", label: "DeepSeek", protocolLabel: "OpenAI Chat", models: [{ id: "d1", label: "D1" }, { id: "d2", label: "D2" }], defaultModel: "d2", selectable: true, reason: null },
    { connectionId: "c", providerId: "openrouter", templateId: "x", label: "订阅", protocolLabel: "OpenAI Responses", models: [{ id: "g", label: "G" }], defaultModel: null, selectable: false, reason: "subscription" },
  ] as const;

  it("默认选中本机默认模型所在的连接和那个模型；没有能选的就切到手动填", () => {
    const draft = initialDraft(sources as never);
    expect(draft).toMatchObject({ segment: "local", connectionId: "b" });
    expect(chosenModel(draft, sources[1] as never)).toBe("d2");
    expect(draftToSource(draft, sources as never)).toEqual({ kind: "local", providerId: "deepseek", connectionId: "b", model: "d2" });
    expect(initialDraft([sources[2]] as never)).toMatchObject({ segment: "manual", connectionId: null });
  });

  it("选中不能选的连接、手动没填齐都得不到来源", () => {
    const draft = initialDraft(sources as never);
    expect(draftToSource({ ...draft, connectionId: "c" }, sources as never)).toBeNull();
    expect(draftToSource({ ...draft, segment: "manual" }, sources as never)).toBeNull();
    expect(draftToSource({ ...draft, segment: "manual", manual: { type: "anthropic-messages", model: " m ", baseUrl: " https://x.com ", key: " k ", authScheme: "bearer" } }, sources as never))
      .toEqual({ kind: "manual", type: "anthropic-messages", baseUrl: "https://x.com", model: "m", key: "k", authScheme: "bearer" });
    expect(draftToSource({ ...draft, segment: "manual", manual: { type: "openai-completions", model: "m", baseUrl: "https://x.com", key: "k", authScheme: "bearer" } }, sources as never))
      .not.toHaveProperty("authScheme");
  });
});
