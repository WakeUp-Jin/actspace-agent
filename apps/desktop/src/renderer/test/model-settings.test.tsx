import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DesktopBridge } from "@actspace/shared/desktop-bridge";
import { SettingsPage } from "../components/settings/SettingsPage";
import { TooltipProvider } from "../components/ui/Tooltip";
import { createModelConnectionsMock } from "../mock/model-connections-fixture";
import { setupBridge, type BridgeOverrides } from "./helpers/bridge";

/**
 * 设置 › 模型：用 mock 的有状态实现（种子：DeepSeek 内置、Claude 中转 ×0.6、未填 Key 的 OpenRouter），
 * 每个方法包一层 vi.fn 方便断言调用参数。
 */
type Api = Required<DesktopBridge["modelConnections"]>;
let bridge: ReturnType<typeof setupBridge>;
let api: { [K in keyof Api]: ReturnType<typeof vi.fn<Api[K]>> };

const RELAY = "custom:relay-1";
const relayKey = (apiModel: string) => `custom:connection/${encodeURIComponent(RELAY)}/${encodeURIComponent(apiModel)}`;

beforeEach(() => {
  const mock = createModelConnectionsMock() as Api;
  api = Object.fromEntries(Object.entries(mock).map(([name, fn]) => [name, vi.fn(fn)])) as typeof api;
  bridge = setupBridge(Object.fromEntries(Object.entries(api).map(([name, fn]) => [`modelConnections.${name}`, fn])) as BridgeOverrides);
});

function renderModels() {
  render(
    <TooltipProvider delayDuration={0}>
      <SettingsPage onBack={() => {}} initialSection="model" />
    </TooltipProvider>,
  );
  return screen.findByRole("heading", { name: "默认模型", level: 3 });
}

async function openConnection(name: RegExp) {
  await renderModels();
  await userEvent.click(await screen.findByRole("button", { name }));
  return screen.findByRole("heading", { name: "连接", level: 3 });
}

describe("设置 › 模型", () => {
  it("refreshes an open detail page on catalog updates and ignores late reads", async () => {
    await openConnection(/^Claude 中转/);
    expect(screen.getByText("目录里没有")).toBeInTheDocument();
    const stale = await api.list();
    const fresh = structuredClone(stale);
    const models = fresh.connections.find(row => row.connectionId === RELAY)!.models;
    const updated = models.find(row => row.apiModel === "qwen3-coder-plus")!;
    updated.effective = { ...models[0].effective, label: "New catalog model" };
    let release!: (view: typeof stale) => void;
    api.list.mockImplementationOnce(() => new Promise(resolve => { release = resolve; })).mockResolvedValueOnce(fresh);
    const refresh = () => bridge.emit("settingsChanged", { revision: "unchanged", changedNamespaces: ["models"] });
    act(refresh);
    act(refresh);
    expect(await screen.findByText("New catalog model")).toBeInTheDocument();
    await act(async () => release(stale));
    expect(screen.queryByText("目录里没有")).toBeNull();
  });

  it("lists OpenCode Go under 聚合平台, described by its site", async () => {
    await renderModels();
    await userEvent.click(screen.getByRole("button", { name: /添加连接/ }));
    const row = await screen.findByRole("button", { name: /OpenCode Go/ });
    expect(row).toHaveTextContent("opencode.ai");
    // 一个 Key 接多厂模型：和 OpenRouter 同组，不进「官方」。
    expect(within(screen.getByRole("heading", { name: "聚合平台" }).closest("section")!).getByRole("button", { name: /OpenCode Go/ })).toBe(row);
  });

  it("returns focus to the stable fetch button after an automatically opened picker closes", async () => {
    await renderModels();
    await userEvent.click(screen.getByRole("button", { name: /添加连接/ }));
    await userEvent.click(await screen.findByRole("button", { name: /^Anthropic/ }));
    await userEvent.type(screen.getByLabelText("API Key"), "sk-ant-test");
    await userEvent.click(screen.getByRole("button", { name: "连接" }));
    await screen.findByRole("dialog", { name: "选择可用模型" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: "获取可用模型" })).toHaveFocus());
  });

  it("同名连接在列表和用途菜单中使用同一序号", async () => {
    const view = await api.list();
    const relay = view.connections.find(c => c.connectionId === RELAY)!;
    const other = { ...relay, connectionId: "custom:relay-2", models: relay.models.map(m => ({
      ...m, key: m.key.replace("relay-1", "relay-2") as typeof m.key,
    })) };
    api.list.mockResolvedValue({ ...view, connections: [other, relay] });
    await renderModels();
    for (const name of [/^Claude 中转（1）/, /^Claude 中转（2）/]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
    const selected = screen.getByRole("button", { name: "会话默认模型" });
    expect(selected).toHaveTextContent("Claude Sonnet 4.5 · Claude 中转（1）");
    await userEvent.click(selected);
    expect(await screen.findByRole("group", { name: "Claude 中转（2）" })).toBeInTheDocument();
  });

  it("列表页显示默认模型和连接，中转标出缺上下文的模型", async () => {
    await renderModels();
    expect(screen.getByRole("button", { name: "会话默认模型" })).toHaveTextContent("Claude Sonnet 4.5");
    expect(screen.getByRole("button", { name: "自动审批模型" })).toHaveTextContent("跟随会话默认");
    const relay = screen.getByRole("button", { name: /^Claude 中转/ });
    expect(relay).toHaveTextContent("4 个模型");
    expect(relay).toHaveTextContent("relay.example.com");
    expect(relay).toHaveTextContent("2 个缺上下文");
    expect(screen.getByRole("button", { name: /^OpenRouter/ })).toHaveTextContent("未测试");
  });

  it("用途选择器：选模型保留合法档位，再选档位写入思考", async () => {
    await renderModels();
    await userEvent.click(screen.getByRole("button", { name: "轻量任务模型" }));
    const list = await screen.findByRole("menu", { name: "轻量任务可选模型" });
    await userEvent.click(within(list).getByRole("button", { name: /Claude Haiku 4\.5/ }));
    await waitFor(() => expect(api.updatePurposes).toHaveBeenLastCalledWith({ utility: { model: relayKey("claude-haiku-4-5"), thinking: null } }));

    // 档位在行上「编辑」打开的二级浮层里，和输入框的模型菜单一样。
    await userEvent.click(screen.getByRole("button", { name: "轻量任务模型" }));
    await userEvent.click(await screen.findByRole("button", { name: `编辑 ${relayKey("claude-haiku-4-5")} 选项` }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: /^开/ }));
    await waitFor(() => expect(api.updatePurposes).toHaveBeenLastCalledWith({ utility: { model: relayKey("claude-haiku-4-5"), thinking: "high" } }));
  });

  it("看图只列能看图的模型；选「跟随」清空绑定", async () => {
    await renderModels();
    await userEvent.click(screen.getByRole("button", { name: "自动审批模型" }));
    await userEvent.click(within(await screen.findByRole("menu")).getByRole("button", { name: "跟随会话默认" }));
    await waitFor(() => expect(api.updatePurposes).toHaveBeenLastCalledWith({ autoReview: { model: null, thinking: "off" } }));

    await userEvent.click(screen.getByRole("button", { name: "看图模型" }));
    const list = await screen.findByRole("menu", { name: "看图可选模型" });
    expect(within(list).queryByRole("button", { name: /DeepSeek/ })).not.toBeInTheDocument();
    expect(within(list).getByRole("button", { name: /Claude Sonnet 4\.5/ })).toBeInTheDocument();
    expect(within(list).queryByText("只列出能看图的模型")).not.toBeInTheDocument();
  });

  it("子智能体用途：第一项「跟随主智能体」，选模型保存、不带思考档位", async () => {
    await renderModels();
    await userEvent.click(screen.getByRole("button", { name: "子智能体模型" }));
    const list = await screen.findByRole("menu", { name: "子智能体可选模型" });
    expect(within(list).getByRole("button", { name: "跟随主智能体" })).toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: /^编辑 / })).not.toBeInTheDocument();
    await userEvent.click(within(list).getByRole("button", { name: /Claude Haiku 4\.5/ }));
    await waitFor(() => expect(api.updatePurposes).toHaveBeenLastCalledWith({ subagent: { model: relayKey("claude-haiku-4-5"), thinking: null } }));
  });

  it("添加官方连接：填 Key 后直接建好，弹窗里一个都不预选，勾了才添加", async () => {
    await renderModels();
    await userEvent.click(screen.getByRole("button", { name: /添加连接/ }));
    await userEvent.click(await screen.findByRole("button", { name: /^Anthropic/ }));
    expect(screen.queryByLabelText("服务地址")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("API Key"), "sk-ant-test");
    await userEvent.click(screen.getByRole("button", { name: "连接" }));

    await waitFor(() => expect(api.create).toHaveBeenCalledWith(expect.objectContaining({
      templateId: "anthropic", apiKey: "sk-ant-test", models: [], probe: { ok: true, checkedAt: expect.any(String) },
    })));
    // 弹窗打开时页面其余部分对读屏隐藏，所以标题用 hidden 查。
    expect(await screen.findByRole("heading", { name: "Anthropic", level: 2, hidden: true })).toBeInTheDocument();
    const dialog = await screen.findByRole("dialog", { name: "选择可用模型" });
    expect(dialog).toHaveTextContent("Anthropic · 3 个模型");
    expect(within(dialog).getAllByRole("checkbox").every((box) => box.getAttribute("aria-checked") === "false")).toBe(true);
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeDisabled();

    await userEvent.click(within(dialog).getByRole("checkbox", { name: "Claude Opus 4.1" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(api.addModels).toHaveBeenCalledWith({ connectionId: "anthropic:default", models: [{ apiModel: "claude-opus-4-1", providerFacts: {} }] }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "展开 Claude Opus 4.1" })).toBeInTheDocument();
  });

  it("Key 无效时留在填写页并就地提示", async () => {
    await renderModels();
    await userEvent.click(screen.getByRole("button", { name: /添加连接/ }));
    await userEvent.click(await screen.findByRole("button", { name: /^OpenAI/ }));
    await userEvent.type(screen.getByLabelText("API Key"), "badkey");
    await userEvent.click(screen.getByRole("button", { name: "连接" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("API Key 无效");
    expect(api.create).not.toHaveBeenCalled();
  });

  it("中转拿不到模型列表：说明原因并展开手动添加，目录认出的模型自动填好", async () => {
    await renderModels();
    await userEvent.click(screen.getByRole("button", { name: /添加连接/ }));
    await userEvent.click(await screen.findByRole("button", { name: /^自定义中转/ }));
    await userEvent.type(screen.getByLabelText("服务地址"), "https://relay.test");
    await userEvent.type(screen.getByLabelText("API Key"), "sk-nolist");
    await userEvent.click(screen.getByRole("button", { name: "连接" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("没拿到模型列表：这个服务没有开放模型列表。");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("模型 ID"), "gpt-5");
    expect(await screen.findByText(/认出来了：GPT-5/)).toBeInTheDocument();
    expect(screen.getByLabelText("自定义上下文长度")).toHaveValue("400K");
    await userEvent.click(screen.getByRole("button", { name: "添加" }));
    await waitFor(() => expect(api.addModels).toHaveBeenCalledWith({ connectionId: "custom:relay-2", models: [{ apiModel: "gpt-5" }] }));
    expect(await screen.findByRole("button", { name: "展开 GPT-5" })).toBeInTheDocument();
  });

  it("手动添加时换模型不会沿用另一个模型的 Fast 选择", async () => {
    await api.update({ connectionId: RELAY, protocol: "openai-responses" });
    await openConnection(/^Claude 中转/);
    await userEvent.click(screen.getByRole("button", { name: "添加模型 ID" }));
    const id = screen.getByLabelText("模型 ID");
    await userEvent.type(id, "gpt-6.3-astra");
    await userEvent.click(await screen.findByRole("combobox", { name: "默认速度" }));
    await userEvent.click(await screen.findByRole("option", { name: "Fast" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "默认速度" })).toHaveTextContent("Fast"));
    await userEvent.clear(id);
    await userEvent.type(id, "gpt-6.2-astra");
    expect(await screen.findByRole("combobox", { name: "默认速度" })).toHaveTextContent("默认");
  });

  it("中转可以声明 Fast 能力，默认不启用，取消能力一并清掉默认速度", async () => {
    await api.update({ connectionId: RELAY, protocol: "openai-responses" });
    await openConnection(/^Claude 中转/);
    await userEvent.click(screen.getByRole("button", { name: "展开 qwen3-coder-plus" }));
    expect(screen.getByRole("group", { name: "速度档位" })).toBeInTheDocument();
    const fast = () => screen.getByRole("checkbox", { name: "Fast" });
    expect(screen.queryByRole("combobox", { name: "默认速度" })).toBeNull();
    await userEvent.click(fast());
    const speed = await screen.findByRole("combobox", { name: "默认速度" });
    expect(speed).toHaveTextContent("默认");
    expect(screen.getByText(/Fast 可能额外收费/)).toBeInTheDocument();
    await userEvent.click(speed);
    await userEvent.click(await screen.findByRole("option", { name: "Fast" }));
    await waitFor(() => expect(api.updateModel).toHaveBeenLastCalledWith({ key: relayKey("qwen3-coder-plus"), overrides: { fast: true, defaultSpeed: "fast" } }));
    expect(speed).toHaveTextContent("Fast");
    await userEvent.click(fast());
    await waitFor(() => expect(api.updateModel).toHaveBeenLastCalledWith({ key: relayKey("qwen3-coder-plus"), overrides: { fast: false } }));
    expect(screen.queryByRole("combobox", { name: "默认速度" })).toBeNull();
  });

  it("手动添加：变体按最接近的目录模型填，重复的不能加", async () => {
    await openConnection(/^Claude 中转/);
    await userEvent.click(screen.getByRole("button", { name: "添加模型 ID" }));
    await userEvent.type(screen.getByLabelText("模型 ID"), "claude-sonnet-4-5");
    expect(await screen.findByText("这个模型已经在列表里了。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "添加" })).toBeDisabled();

    await userEvent.clear(screen.getByLabelText("模型 ID"));
    await userEvent.type(screen.getByLabelText("模型 ID"), "claude-haiku-4-5-20251001{Enter}");
    expect(await screen.findByText(/按 Claude Haiku 4\.5 填好了/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "添加" }));
    await waitFor(() => expect(api.addModels).toHaveBeenCalledWith({ connectionId: RELAY, models: [{ apiModel: "claude-haiku-4-5-20251001", overrides: { canonical: "claude-haiku-4-5" } }] }));
  });

  it("模型行：点预设或失焦就保存，改过的可以恢复；目录里没有的给提示，可以按相近模型填", async () => {
    await openConnection(/^Claude 中转/);
    await userEvent.click(screen.getByRole("button", { name: "展开 Claude Sonnet 4.5" }));
    const presets = screen.getByRole("group", { name: "上下文长度" });
    expect(within(presets).getByRole("button", { name: "200K" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByLabelText("自定义上下文长度")).not.toBeInTheDocument();
    // 点「自定义」出现输入框，带着当前值并拿到焦点。
    await userEvent.click(within(presets).getByRole("button", { name: "自定义" }));
    const context = screen.getByLabelText("自定义上下文长度");
    expect(context).toHaveValue("200K");
    expect(context).toHaveFocus();
    await userEvent.clear(context);
    await userEvent.type(context, "180K{Enter}");
    await waitFor(() => expect(api.updateModel).toHaveBeenLastCalledWith({ key: relayKey("claude-sonnet-4-5"), overrides: { contextWindow: 180_000 } }));
    await userEvent.click(await screen.findByRole("button", { name: "恢复上下文长度" }));
    await waitFor(() => expect(api.updateModel).toHaveBeenLastCalledWith({ key: relayKey("claude-sonnet-4-5"), overrides: null }));
    // 点预设直接保存。
    await userEvent.click(within(screen.getByRole("group", { name: "上下文长度" })).getByRole("button", { name: "1M" }));
    await waitFor(() => expect(api.updateModel).toHaveBeenLastCalledWith({ key: relayKey("claude-sonnet-4-5"), overrides: { contextWindow: 1_000_000 } }));
    await userEvent.click(screen.getByRole("button", { name: "收起 Claude Sonnet 4.5" }));

    await userEvent.click(screen.getByRole("button", { name: "展开 claude-sonnet-4-5-20250929" }));
    expect(screen.getByText(/像是 Claude Sonnet 4\.5 的日期版本/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "按 Claude Sonnet 4.5 填" }));
    await waitFor(() => expect(api.updateModel).toHaveBeenLastCalledWith({ key: relayKey("claude-sonnet-4-5-20250929"), overrides: { canonical: "claude-sonnet-4-5" } }));
    expect(await screen.findByRole("button", { name: "不按 Claude Sonnet 4.5 填" })).toBeInTheDocument();
  });

  it("参照已知模型填：借上下文和价格，名字留着自己的；不按它填时一并还原", async () => {
    await openConnection(/^Claude 中转/);
    await userEvent.click(screen.getByRole("button", { name: "展开 qwen3-coder-plus" }));
    expect(screen.getByText(/目录里没有这个模型/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "参照已知模型填" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Claude Haiku 4.5" }));
    await waitFor(() => expect(api.updateModel).toHaveBeenLastCalledWith({ key: relayKey("qwen3-coder-plus"), overrides: { canonical: "claude-haiku-4-5", label: "qwen3-coder-plus" } }));
    expect(await screen.findByRole("button", { name: "收起 qwen3-coder-plus" })).toBeInTheDocument();
    expect(screen.getByText("按 Claude Haiku 4.5 填")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "恢复显示名称" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "不按 Claude Haiku 4.5 填" }));
    await waitFor(() => expect(api.updateModel).toHaveBeenLastCalledWith({ key: relayKey("qwen3-coder-plus"), overrides: null }));
  });

  it("移除模型：展开后才有移除；原位给撤销，撤销后不调用移除；关掉撤销条才真正移除", async () => {
    await openConnection(/^Claude 中转/);
    expect(screen.queryByRole("button", { name: "移除 Claude Sonnet 4.5" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "展开 Claude Sonnet 4.5" }));
    await userEvent.click(screen.getByRole("button", { name: "移除 Claude Sonnet 4.5" }));
    const undoBar = () => screen.getByText(/^已移除/).closest("[role=status]") as HTMLElement;
    expect(undoBar()).toHaveTextContent("已移除 Claude Sonnet 4.5，「会话默认」需要重新选一个模型。");
    expect(screen.queryByRole("button", { name: "展开 Claude Sonnet 4.5" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(screen.getByRole("button", { name: "展开 Claude Sonnet 4.5" })).toBeInTheDocument();
    expect(api.removeModel).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "展开 qwen3-coder-plus" }));
    await userEvent.click(screen.getByRole("button", { name: "移除 qwen3-coder-plus" }));
    await userEvent.click(within(undoBar()).getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(api.removeModel).toHaveBeenCalledWith({ key: relayKey("qwen3-coder-plus") }));
    expect(screen.queryByRole("button", { name: "展开 qwen3-coder-plus" })).not.toBeInTheDocument();
  });

  it("修改服务地址即清除旧探测提示，直接点获取时先等失焦保存", async () => {
    await openConnection(/^Claude 中转/);
    api.probe.mockResolvedValueOnce({ ok: false, message: "旧地址失败", checkedAt: new Date().toISOString(), models: [], listSource: "none" });
    const fetch = () => screen.getByRole("button", { name: "获取可用模型" });
    await userEvent.click(fetch());
    expect(await screen.findByRole("alert")).toHaveTextContent("旧地址失败");
    const address = screen.getByLabelText("服务地址");
    await userEvent.clear(address);
    await userEvent.type(address, "https://replacement.test");
    await userEvent.tab();
    await waitFor(() => expect(screen.queryByText(/旧地址失败/)).not.toBeInTheDocument());
    expect(await screen.findByText("未测试")).toBeInTheDocument();
    const pending = Promise.withResolvers<void>();
    const save = api.update.getMockImplementation()!;
    api.update.mockImplementationOnce(async input => { await pending.promise; return save(input); });
    await userEvent.type(address, "/v1");
    await userEvent.click(fetch());
    expect(api.update).toHaveBeenCalledTimes(2);
    expect(api.probe).toHaveBeenCalledTimes(1);
    pending.resolve();
    await screen.findByRole("dialog");
    expect(api.probe).toHaveBeenCalledTimes(2);
  });

  const picker = async () => {
    await userEvent.click(screen.getByRole("button", { name: "获取可用模型" }));
    return within(await screen.findByRole("dialog"));
  };

  it("获取可用模型：已添加项可以取消和重勾，复原或取消不写入", async () => {
    await openConnection(/^Claude 中转/);
    const dialog = await picker();
    expect(dialog.getByText(/Claude 中转 · /)).toBeInTheDocument();
    const added = dialog.getByRole("checkbox", { name: "Claude Sonnet 4.5" });
    expect(added).toBeChecked();
    await userEvent.click(added);
    expect(added).not.toBeChecked();
    expect(dialog.getByText(/会话默认/)).toBeInTheDocument();
    await userEvent.click(added);
    expect(added).toBeChecked();
    expect(dialog.getByRole("button", { name: "保存" })).toBeDisabled();
    await userEvent.click(added);
    await userEvent.click(dialog.getByRole("checkbox", { name: "GPT-5 mini" }));
    await userEvent.click(dialog.getByRole("button", { name: "取消" }));
    expect(api.removeModel).not.toHaveBeenCalled();
    expect(api.addModels).not.toHaveBeenCalled();
  });

  it("获取可用模型：全选只添加新模型，全部已添加时也能取消全选、保存空选择并重开", async () => {
    await openConnection(/^Claude 中转/);
    const dialog = await picker();
    await userEvent.click(dialog.getByRole("button", { name: "全选" }));
    expect(dialog.getByText(/已选 4 个/)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "保存" }));
    expect(api.addModels).toHaveBeenCalledWith({ connectionId: RELAY, models: [{ apiModel: "gpt-5-mini", providerFacts: {} }] });
    expect(await screen.findByRole("button", { name: "展开 GPT-5 mini" })).toBeInTheDocument();
    const all = await picker();
    await userEvent.click(all.getByRole("button", { name: "取消全选" }));
    expect(all.getByText(/已选 0 个/)).toBeInTheDocument();
    await userEvent.click(all.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.addModels).toHaveBeenCalledTimes(1);
    expect(api.removeModel).toHaveBeenCalledTimes(4);
    expect(screen.getByRole("button", { name: "展开 Claude Haiku 4.5" })).toBeInTheDocument();
    expect((await picker()).queryAllByRole("checkbox", { checked: true })).toHaveLength(0);
  });

  it("获取可用模型：搜索只切换可见项，混合增删保留自定义值、列表外模型和其他连接", async () => {
    const before = await api.list();
    const { key } = before.connections.find(c => c.connectionId === RELAY)!.models.find(m => m.apiModel === "qwen3-coder-plus")!;
    await api.updateModel({ key, overrides: { contextWindow: 12345 } });
    await openConnection(/^Claude 中转/);
    const dialog = await picker();
    await userEvent.click(dialog.getByRole("checkbox", { name: "GPT-5 mini" }));
    await userEvent.type(dialog.getByLabelText("搜索模型"), "20250929");
    await userEvent.click(dialog.getByRole("button", { name: "取消全选" }));
    await userEvent.clear(dialog.getByLabelText("搜索模型"));
    expect(dialog.getByRole("checkbox", { name: "GPT-5 mini" })).toBeChecked();
    expect(dialog.getByText(/添加 1 个.*移除 1 个/)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.removeModel).toHaveBeenCalledExactlyOnceWith({ key: relayKey("claude-sonnet-4-5-20250929") });
    expect(api.addModels).toHaveBeenCalledExactlyOnceWith({ connectionId: RELAY, models: [{ apiModel: "gpt-5-mini", providerFacts: {} }] });
    const after = await api.list();
    expect(after.connections.filter(c => c.connectionId !== RELAY)).toEqual(before.connections.filter(c => c.connectionId !== RELAY));
    expect(after.connections.find(c => c.connectionId === RELAY)!.models.find(m => m.key === key)?.overrides).toEqual({ contextWindow: 12345 });
    expect(screen.getByRole("button", { name: "展开 Claude Haiku 4.5" })).toBeInTheDocument();
    const reopened = await picker();
    expect(reopened.getByRole("checkbox", { name: "GPT-5 mini" })).toBeChecked();
    expect(reopened.getByRole("checkbox", { name: /20250929/ })).not.toBeChecked();
  });

  it("获取可用模型：移除失败只重试剩余变更", async () => {
    await openConnection(/^Claude 中转/);
    const dialog = await picker();
    await userEvent.click(dialog.getByRole("checkbox", { name: "GPT-5 mini" }));
    await userEvent.click(dialog.getByRole("checkbox", { name: "qwen3-coder-plus" }));
    api.removeModel.mockRejectedValueOnce(new Error("暂时无法移除"));
    await userEvent.click(dialog.getByRole("button", { name: "保存" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("暂时无法移除");
    await userEvent.click(dialog.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.addModels).toHaveBeenCalledTimes(1);
    expect(api.removeModel).toHaveBeenCalledTimes(2);
  });

  it("连接字段失焦即保存；倍率填错会退回原值；删除连接要点两次", async () => {
    await openConnection(/^Claude 中转/);
    const name = screen.getByLabelText("名称");
    await userEvent.clear(name);
    await userEvent.type(name, "我的中转{Enter}");
    await waitFor(() => expect(api.update).toHaveBeenCalledWith({ connectionId: RELAY, label: "我的中转" }));
    expect(await screen.findByText("已保存")).toBeInTheDocument();

    const multiplier = screen.getByLabelText("价格倍率");
    await userEvent.clear(multiplier);
    await userEvent.type(multiplier, "abc{Enter}");
    expect(multiplier).toHaveValue("0.6");
    expect(api.update).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(api.remove).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith({ connectionId: RELAY }));
    expect(await screen.findByRole("heading", { name: "默认模型", level: 3 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^我的中转/ })).not.toBeInTheDocument();
  });

  it("Anthropic 连接可以选提示缓存时长；官方 DeepSeek 连接没有这一行", async () => {
    await openConnection(/^Claude 中转/);
    const select = screen.getByRole("combobox", { name: "提示缓存" });
    expect(select).toHaveTextContent("5 分钟");
    expect(screen.getByText("1 小时写入按输入价 2 倍计")).toBeInTheDocument();
    await userEvent.click(select);
    await userEvent.click(await screen.findByRole("option", { name: "1 小时" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledWith({ connectionId: RELAY, promptCacheMode: "long" }));
    expect(await screen.findByRole("combobox", { name: "提示缓存" })).toHaveTextContent("1 小时");
    await userEvent.click(screen.getByRole("button", { name: "返回模型" }));
    await userEvent.click(await screen.findByRole("button", { name: /^DeepSeek/ }));
    await screen.findByRole("heading", { name: "连接", level: 3 });
    expect(screen.queryByRole("combobox", { name: "提示缓存" })).not.toBeInTheDocument();
  });

  it("余额读取失败时就地反馈，并可重试恢复", async () => {
    api.getBalance.mockRejectedValueOnce(new Error("deepseek balance request failed."));
    await openConnection(/^DeepSeek/);
    expect(await screen.findByRole("alert")).toHaveTextContent("余额读取失败");
    expect(screen.queryByText(/deepseek balance request failed/)).not.toBeInTheDocument();
    expect(screen.queryByText("余额 ¥86.52")).not.toBeInTheDocument();

    const restored = await (createModelConnectionsMock() as Api).getBalance({ connectionId: "deepseek:default" });
    let finishRetry!: (value: typeof restored) => void;
    api.getBalance.mockImplementationOnce(() => new Promise((resolve) => { finishRetry = resolve; }));
    await userEvent.click(screen.getByRole("button", { name: "重试余额" }));
    const retry = screen.getByRole("button", { name: "重试余额" });
    expect(retry).toBeDisabled();
    expect(retry).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("余额读取中…")).toHaveAttribute("role", "status");
    await userEvent.click(retry);
    expect(api.getBalance).toHaveBeenCalledTimes(2);
    finishRetry(restored);
    expect(await screen.findByText("余额 ¥86.52")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(api.getBalance).toHaveBeenCalledTimes(2);
  });

  it("离开连接详情后忽略迟到的余额失败", async () => {
    let failBalance!: (reason: Error) => void;
    api.getBalance.mockImplementationOnce(() => new Promise((_resolve, reject) => { failBalance = reject; }));
    await openConnection(/^DeepSeek/);
    expect(screen.getByText("余额读取中…")).toHaveAttribute("role", "status");
    await userEvent.click(screen.getByRole("button", { name: "返回模型" }));
    await userEvent.click(await screen.findByRole("button", { name: /^OpenRouter/ }));
    failBalance(new Error("late balance failure"));
    await waitFor(() => expect(screen.getByRole("heading", { name: "OpenRouter", level: 2 })).toBeInTheDocument());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/余额读取/)).not.toBeInTheDocument();
  });

  it("官方连接显示余额、名称只读、没有计费；OpenRouter 可以填管理 Key", async () => {
    await openConnection(/^DeepSeek/);
    expect(await screen.findByText("余额 ¥86.52")).toBeInTheDocument();
    expect(screen.queryByLabelText("协议")).not.toBeInTheDocument();
    expect(screen.getByLabelText("名称")).toBeDisabled();
    expect(screen.queryByLabelText("价格倍率")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "返回模型" }));

    await userEvent.click(await screen.findByRole("button", { name: /^OpenRouter/ }));
    await userEvent.type(await screen.findByLabelText("管理 Key"), "sk-or-mgmt");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledWith({ connectionId: "openrouter:default", managementKey: "sk-or-mgmt" }));
  });
});
