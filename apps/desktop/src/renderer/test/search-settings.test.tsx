import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AppSettings } from "@actspace/shared";
import { SearchSettings } from "../components/settings/SearchSettings";
import { SettingsSaveNoticeProvider } from "../components/settings/SettingsPrimitives";

function makeSettings(connected: Array<"zhipu" | "tavily" | "tinyfish" | "exa"> = ["zhipu"], disabledTools: string[] = []): AppSettings {
  return {
    version: 1,
    defaultModelId: null,
    providers: { deepseek: { hasApiKey: false }, kimi: { hasApiKey: false } },
    searchProviders: {
      zhipu: { hasApiKey: connected.includes("zhipu") },
      tavily: { hasApiKey: connected.includes("tavily") },
      tinyfish: { hasApiKey: connected.includes("tinyfish") },
      exa: { hasApiKey: connected.includes("exa") },
    },
    agent: { systemPromptPath: "/tmp/main-agent.md", temperature: null, maxTokens: null, disabledTools, bashAlwaysAsk: false },
    skills: { disabled: [] },
  } as AppSettings;
}

function renderSearch(overrides: Partial<Parameters<typeof SearchSettings>[0]> = {}) {
  const props = {
    settings: makeSettings(),
    settingsV4: null,
    onUpdate: vi.fn(),
    onUpdateNamespace: vi.fn(async () => null),
    onSaveProviderKey: vi.fn(async () => ({ ok: true as const })),
    onClearProvider: vi.fn(async () => {}),
    ...overrides,
  };
  render(<SettingsSaveNoticeProvider><SearchSettings {...props} /></SettingsSaveNoticeProvider>);
  return props;
}


describe("SearchSettings", () => {
  it("lists the five channels without logos and counts connected ones", () => {
    renderSearch();
    expect(screen.getByRole("heading", { name: "搜索通道", level: 3 })).toBeInTheDocument();
    expect(screen.getByText("1 / 5 已连接")).toBeInTheDocument();
    expect(screen.getByText("智谱 Web Search")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "管理智谱 Web Search" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "启用 智谱 Web Search 搜索" })).toBeChecked();
    for (const name of ["DeepSeek", "Tavily", "TinyFish", "Exa"]) {
      expect(screen.getByRole("button", { name: `连接${name}` })).toHaveTextContent("连接");
      expect(screen.queryByRole("switch", { name: `启用 ${name} 搜索` })).not.toBeInTheDocument();
    }
    expect(screen.queryByText("已连接")).not.toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("connects Tavily from the key dialog and switches it on the first time", async () => {
    const props = renderSearch({ onUpdateNamespace: vi.fn(async () => ({ revision: "r" }) as never), settingsV4: { revision: "r", settings: { tools: { disabledTools: [], bash: { alwaysAsk: false }, searchProviders: {} } } } as never });
    await userEvent.click(screen.getByRole("button", { name: "连接Tavily" }));
    expect(screen.getByRole("dialog", { name: "Tavily" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "断开服务" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Tavily API Key"), "tvly-test");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(props.onSaveProviderKey).toHaveBeenCalledWith("tavily", "tvly-test"));
    await waitFor(() => expect(screen.queryByLabelText("Tavily API Key")).not.toBeInTheDocument());
    expect(props.onUpdateNamespace).toHaveBeenCalledWith({ namespace: "tools", patch: { searchProviders: { tavily: { enabled: true } } } });
    // 保存 Key 的「已连接」与开关写入的「已保存」先后顺序不定，只要求出现提示。
    expect(await screen.findByRole("status")).toHaveTextContent(/已连接|已保存/);
  });

  it("keeps the typed key and shows the error when saving fails", async () => {
    const props = renderSearch({ onSaveProviderKey: vi.fn(async () => ({ ok: false as const, error: "Key 无效" })) });
    await userEvent.click(screen.getByRole("button", { name: "连接Exa" }));
    await userEvent.type(screen.getByLabelText("Exa API Key"), "exa-bad");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Key 无效");
    expect(screen.getByLabelText("Exa API Key")).toHaveValue("exa-bad");
    expect(props.onUpdateNamespace).not.toHaveBeenCalled();
  });

  it("disconnects from the ⋯ dialog only after a second click", async () => {
    const props = renderSearch();
    await userEvent.click(screen.getByRole("button", { name: "管理智谱 Web Search" }));
    expect(screen.getByLabelText("智谱 Web Search API Key")).toHaveAttribute("placeholder", "已保存在本机，粘贴新 Key 替换");
    await userEvent.click(screen.getByRole("button", { name: "断开服务" }));
    expect(props.onClearProvider).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "再点一次，清除配置" }));
    await waitFor(() => expect(props.onClearProvider).toHaveBeenCalledWith("zhipu"));
  });

  it("offers no disconnect for DeepSeek because its key belongs to the model connection", async () => {
    const settings = makeSettings(); settings.providers.deepseek.hasApiKey = true;
    renderSearch({ settings });
    await userEvent.click(screen.getByRole("button", { name: "管理DeepSeek" }));
    expect(screen.getByRole("dialog", { name: "DeepSeek" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "断开服务" })).not.toBeInTheDocument();
  });

  it("turning off web search writes web_search into disabledTools and keeps channels usable", async () => {
    const props = renderSearch();
    await userEvent.click(screen.getByRole("switch", { name: "允许联网搜索" }));
    expect(props.onUpdate).toHaveBeenCalledWith({ agent: { disabledTools: ["web_search"] } });
    expect(screen.getByRole("button", { name: "连接Tavily" })).toBeEnabled();
  });
});


describe("DeepSeek settings opt-in", () => {
  function snapshot() {
    return { revision: "test", settings: { tools: { disabledTools: [], bash: { alwaysAsk: false }, searchProviders: { zhipu: { enabled: true }, deepseek: { enabled: false } }, deepseekFetchEnabled: false } } } as unknown as import("@actspace/shared").SettingsV4Snapshot;
  }
  it("reuses a model key but keeps both paid capabilities off and writes independent patches", async () => {
    const settings = makeSettings(); settings.providers.deepseek.hasApiKey = true;
    const props = renderSearch({ settings, settingsV4: snapshot(), onUpdateNamespace: vi.fn(async () => snapshot()) });
    expect(screen.getByRole("switch", { name: "启用 DeepSeek 搜索" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "使用 DeepSeek 抓取网页" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "启用 智谱 Web Search 搜索" })).toBeChecked();
    await userEvent.click(screen.getByRole("switch", { name: "启用 DeepSeek 搜索" }));
    await waitFor(() => expect(props.onUpdateNamespace).toHaveBeenCalledWith({ namespace: "tools", patch: { searchProviders: { deepseek: { enabled: true } } } }));
    await userEvent.click(screen.getByRole("switch", { name: "使用 DeepSeek 抓取网页" }));
    expect(props.onUpdateNamespace).toHaveBeenLastCalledWith({ namespace: "tools", patch: { deepseekFetchEnabled: true } });
    expect(screen.getByRole("switch", { name: "启用 智谱 Web Search 搜索" })).toBeChecked();
  });
  it("disables paid fetch without a key and reports failed writes", async () => {
    renderSearch({ settingsV4: snapshot(), onUpdateNamespace: vi.fn(async () => null) });
    expect(screen.getByRole("switch", { name: "使用 DeepSeek 抓取网页" })).toBeDisabled();
    await userEvent.click(screen.getByRole("switch", { name: "启用 智谱 Web Search 搜索" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("保存失败");
    expect(screen.getByRole("switch", { name: "启用 智谱 Web Search 搜索" })).toBeChecked();
  });
});

describe("DeepSeek deep search switch", () => {
  const NAME = "使用 DeepSeek 深度搜索";
  function snapshot(deepseekDeepSearchEnabled: boolean, disabledTools: string[] = []) {
    return { revision: "test", settings: { tools: { disabledTools, bash: { alwaysAsk: false }, searchProviders: {}, deepseekFetchEnabled: false, deepseekDeepSearchEnabled } } } as unknown as import("@actspace/shared").SettingsV4Snapshot;
  }
  function withKey(disabledTools: string[] = []) {
    const settings = makeSettings(["zhipu"], disabledTools); settings.providers.deepseek.hasApiKey = true;
    return settings;
  }

  it("sits under the web search switch and describes cost with a key", () => {
    renderSearch({ settings: withKey(), settingsV4: snapshot(true) });
    const switches = screen.getAllByRole("switch").map(item => item.getAttribute("aria-label"));
    expect(switches.slice(0, 2)).toEqual(["允许联网搜索", NAME]);
    expect(screen.getByText("问题将发送至 DeepSeek · 搜索 ¥0.005 / 次，另计模型用量")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: NAME })).toBeChecked();
    expect(screen.getByRole("switch", { name: NAME })).toBeEnabled();
  });

  it("asks to connect DeepSeek without a key and shows off even when stored on", () => {
    renderSearch({ settingsV4: snapshot(true) });
    expect(screen.getAllByText("请先连接 DeepSeek").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("switch", { name: NAME })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: NAME })).toBeDisabled();
  });

  it("is disabled before settings load", () => {
    renderSearch({ settings: withKey(), settingsV4: null });
    expect(screen.getByRole("switch", { name: NAME })).toBeDisabled();
  });

  it("is disabled while web search is off but still shows the stored value", () => {
    renderSearch({ settings: withKey(["web_search"]), settingsV4: snapshot(true, ["web_search"]) });
    expect(screen.getByRole("switch", { name: NAME })).toBeDisabled();
    expect(screen.getByRole("switch", { name: NAME })).toBeChecked();
  });

  it("is disabled while a save is in flight and saves only its own field", async () => {
    let finish!: (value: import("@actspace/shared").SettingsV4Snapshot) => void;
    const onUpdateNamespace = vi.fn(() => new Promise<import("@actspace/shared").SettingsV4Snapshot>(resolve => { finish = resolve; }));
    renderSearch({ settings: withKey(), settingsV4: snapshot(false), onUpdateNamespace });
    await userEvent.click(screen.getByRole("switch", { name: NAME }));
    expect(onUpdateNamespace).toHaveBeenCalledWith({ namespace: "tools", patch: { deepseekDeepSearchEnabled: true } });
    expect(screen.getByRole("switch", { name: NAME })).toBeDisabled();
    finish(snapshot(true));
    await waitFor(() => expect(screen.getByRole("switch", { name: NAME })).toBeEnabled());
  });
});
