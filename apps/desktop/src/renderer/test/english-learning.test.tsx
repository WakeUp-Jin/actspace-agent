import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_SPEECH_SETTINGS, type EnglishLearningState, type SettingsV4UpdateInput } from "@actspace/shared";
import { EnglishLearningCapability } from "../components/extensions/EnglishLearningCapability";
import { SpeechServiceRow } from "../components/settings/SpeechService";
import { useSettings } from "../components/settings/use-settings";
import { SettingsSaveNoticeProvider } from "../components/settings/SettingsPrimitives";
import { TooltipProvider } from "../components/ui/Tooltip";
import { setupBridge } from "./helpers/bridge";

const initial: EnglishLearningState = { enabled: false, targetSessionId: null, revision: 0, promptStatus: "off", speechStatus: "unconfigured", queuedSegments: 0, hasApiKey: false, error: null, notice: null };
function bridge() {
  const snapshot = { version: 4, revision: "one", settings: { general: {}, media: { speech: { ...DEFAULT_SPEECH_SETTINGS } } } };
  const api = {
    "englishLearning.getState": vi.fn(async () => initial),
    "settings.getV4": vi.fn(async () => snapshot),
    "sessions.list": vi.fn(async () => [
      { id: "old", title: "Old", updatedAt: "2026-09-01", agentRunCount: 0 },
      { id: "new", title: "New", updatedAt: "2026-09-06", agentRunCount: 0 },
      { id: "child", title: "Child", updatedAt: "2026-09-07", isChildSession: true, agentRunCount: 0 },
    ]),
    "events.englishLearningStateChanged": vi.fn(() => () => {}),
    "englishLearning.setTarget": vi.fn(async (input) => ({ ...initial, enabled: input.enabled, targetSessionId: input.enabled ? input.sessionId : null, revision: 1, promptStatus: input.enabled ? "active" : "off" })),
    "settings.updateV4": vi.fn(async () => ({ ok: true, snapshot })),
    "providers.setKey": vi.fn(async () => ({ ok: true })), "providers.clearKey": vi.fn(async () => ({ ok: true })),
  };
  setupBridge(api);
  return api;
}

describe("English learning controls", () => {
  it("saves speed and the first key once, then uses the new revision for the next edit", async () => {
    let revision = 1;
    let speed = 1;
    let hasApiKey = false;
    const snapshot = () => ({ version: 4, revision: String(revision),
      settings: { media: { speech: { ...DEFAULT_SPEECH_SETTINGS, speed } } } });
    const setKey = vi.fn(async () => { hasApiKey = true; revision++; return { ok: true }; });
    const update = vi.fn(async (change: SettingsV4UpdateInput) => {
      if (change.namespace !== "media" || !change.patch.speech) throw new Error("Expected speech settings");
      if (change.expectedRevision !== String(revision)) return { ok: false, latest: snapshot(), message: "设置已变更。" };
      speed = change.patch.speech.speed; revision++;
      return { ok: true, snapshot: snapshot() };
    });
    setupBridge({ "settings.get": async () => ({}), "settings.getV4": async () => snapshot(),
      "settings.updateV4": update, "providers.setKey": setKey, "events.englishLearningStateChanged": () => () => {},
      "englishLearning.getState": async () => ({ ...initial, hasApiKey, revision }) });
    function Fixture() {
      const { settingsV4, updateNamespace, refresh } = useSettings();
      return <SpeechServiceRow settingsV4={settingsV4} onUpdateNamespace={updateNamespace} onRefresh={refresh} />;
    }
    render(<TooltipProvider><SettingsSaveNoticeProvider><Fixture /></SettingsSaveNoticeProvider></TooltipProvider>);
    const user = userEvent.setup();
    const open = await screen.findByRole("button", { name: "配置语音播放" });
    await waitFor(() => expect(open).toBeEnabled());
    await user.click(open);
    await user.type(screen.getByLabelText("MiniMax 语音 API Key"), "local-placeholder");
    await user.click(screen.getByRole("button", { name: "语音语速增大" }));
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(speed).toBe(1.1);
    await user.click(await screen.findByRole("button", { name: "管理语音播放" }));
    await user.click(screen.getByRole("button", { name: "语音语速增大" }));
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(speed).toBe(1.2);
    expect(setKey).toHaveBeenCalledOnce();
    expect(update.mock.calls.map(([input]) => input.expectedRevision)).toEqual(["1", "3"]);
  });

  it("distinguishes same-titled local targets, excluding side chats and remote hosts", async () => {
    const api = bridge();
    const user = userEvent.setup();
    const same = { title: "对照", updatedAt: "2026-09-08T12:00:00Z", agentRunCount: 0 };
    const items = [
      { ...same, id: "remote", hostId: "server" },
      { ...same, id: "aside", sideChatParentId: "a" },
      { ...same, id: "b" },
      { ...same, id: "a" },
    ];
    api["sessions.list"].mockResolvedValue(items);
    render(<EnglishLearningCapability />);
    const toggle = screen.getByRole("switch", { name: "开启英语辅助学习" });
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(toggle);
    expect(api["englishLearning.setTarget"]).toHaveBeenCalledWith({ enabled: true, sessionId: "a" });
    await user.click(screen.getByRole("combobox", { name: "英语学习目标会话" }));
    const choices = screen.getAllByRole("option");
    expect(choices).toHaveLength(2);
    expect(choices[0].textContent).not.toBe(choices[1].textContent);
    await user.click(choices[1]);
    expect(api["englishLearning.setTarget"]).toHaveBeenLastCalledWith({ enabled: true, sessionId: "b" });
  });
  it("chooses the latest main session, enables it, and preserves state on failure", async () => {
    const api = bridge(); const user = userEvent.setup(); render(<EnglishLearningCapability />);
    const toggle = screen.getByRole("switch", { name: "开启英语辅助学习" });
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(toggle);
    expect(api["englishLearning.setTarget"]).toHaveBeenCalledWith({ enabled: true, sessionId: "new" });
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    const target = screen.getByRole("combobox", { name: "英语学习目标会话" });
    expect(target).toHaveTextContent("New");
    await user.click(target);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["New", "Old"]);
    api["englishLearning.setTarget"].mockRejectedValueOnce(new Error("failed"));
    await user.click(screen.getByRole("option", { name: "Old" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("无法更改");
    expect(api["englishLearning.setTarget"]).toHaveBeenLastCalledWith({ enabled: true, sessionId: "old" });
    expect(screen.getByRole("combobox", { name: "英语学习目标会话" })).toHaveTextContent("New");
  });
  function renderSpeechRow(hasApiKey: boolean) {
    const api = bridge();
    let current: EnglishLearningState = { ...initial, hasApiKey, speechStatus: hasApiKey ? "idle" : "unconfigured" };
    api["englishLearning.getState"].mockImplementation(async () => current);
    api["providers.setKey"].mockImplementation(async () => { current = { ...current, hasApiKey: true, speechStatus: "idle", revision: current.revision + 1 }; return { ok: true }; });
    api["providers.clearKey"].mockImplementation(async () => { current = { ...current, hasApiKey: false, speechStatus: "unconfigured", revision: current.revision + 1 }; return { ok: true }; });
    const onUpdateNamespace = vi.fn(async () => null);
    render(
      <TooltipProvider delayDuration={0}>
        <SettingsSaveNoticeProvider>
          <SpeechServiceRow settingsV4={{ version: 4, revision: "one", settings: { media: { speech: { ...DEFAULT_SPEECH_SETTINGS } } } } as never} onUpdateNamespace={onUpdateNamespace} onRefresh={vi.fn()} />
        </SettingsSaveNoticeProvider>
      </TooltipProvider>,
    );
    return { api, onUpdateNamespace };
  }

  it("speech row without a key shows only 配置 and no switch, and saves key plus preferences from the dialog", async () => {
    const { api, onUpdateNamespace } = renderSpeechRow(false);
    const user = userEvent.setup();
    const configure = await screen.findByRole("button", { name: "配置语音播放" });
    await waitFor(() => expect(configure).toBeEnabled());
    expect(configure).toHaveTextContent("配置");
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    await user.click(configure);
    expect(screen.getByRole("dialog", { name: "语音播放 · MiniMax" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "断开服务" })).not.toBeInTheDocument();
    const modelSelect = screen.getByRole("combobox", { name: "语音模型" });
    expect(modelSelect).toHaveTextContent("speech-2.8-turbo");
    await user.click(modelSelect);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["speech-2.8-hd", "speech-2.8-turbo", "speech-2.6-hd", "speech-2.6-turbo", "speech-02-hd", "speech-02-turbo", "speech-01-hd", "speech-01-turbo"]);
    await user.click(screen.getByRole("option", { name: "speech-2.8-hd" }));
    const voice = screen.getByLabelText("语音音色");
    await user.clear(voice); await user.type(voice, "my-voice");
    await user.type(screen.getByLabelText("MiniMax 语音 API Key"), "speech-canary");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(api["providers.setKey"]).toHaveBeenCalledWith({ provider: "speech-minimax", apiKey: "speech-canary" });
    expect(onUpdateNamespace).toHaveBeenCalledWith({ namespace: "media", patch: { speech: { ...DEFAULT_SPEECH_SETTINGS, model: "speech-2.8-hd", voiceId: "my-voice" } } });
    expect(await screen.findByRole("button", { name: "管理语音播放" })).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("keeps a fast failure notification when preview returns an older synthesizing state", async () => {
    const configured: EnglishLearningState = { ...initial, hasApiKey: true, speechStatus: "idle" };
    let notify!: (value: EnglishLearningState) => void;
    const error = { code: "minimax_1008", message: "MiniMax 余额不足，请检查账户额度。" };
    setupBridge({
      "englishLearning.getState": async () => configured,
      "events.englishLearningStateChanged": (fn) => { notify = fn; return () => {}; },
      "englishLearning.previewSpeech": async () => {
        notify({ ...configured, revision: 2, speechStatus: "error", error });
        return { ...configured, revision: 1, speechStatus: "synthesizing" };
      },
    });
    render(<TooltipProvider><SettingsSaveNoticeProvider>
      <SpeechServiceRow settingsV4={{ settings: { media: { speech: DEFAULT_SPEECH_SETTINGS } } } as never}
        onUpdateNamespace={vi.fn()} onRefresh={vi.fn()} />
    </SettingsSaveNoticeProvider></TooltipProvider>);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "管理语音播放" }));
    await user.click(screen.getByRole("button", { name: "试听已保存配置" }));
    expect(await screen.findByText(error.message)).toBeVisible();
    expect(screen.getByRole("button", { name: "试听已保存配置" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "停止播放" })).not.toBeInTheDocument();
  });

  it("keeps the replacement key untouched on a preferences conflict", async () => {
    const { api, onUpdateNamespace } = renderSpeechRow(true);
    onUpdateNamespace.mockRejectedValueOnce(new Error("设置已变更。"));
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "管理语音播放" }));
    await user.type(screen.getByLabelText("MiniMax 语音 API Key"), "local-replacement");
    await user.click(screen.getByRole("button", { name: "语音语速增大" }));
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("保存失败，输入已保留，请重试。")).toBeVisible();
    expect(api["providers.setKey"]).not.toHaveBeenCalled();
    expect(screen.getByLabelText("MiniMax 语音 API Key")).toHaveValue("local-replacement");
  });

  it("speech row with a key saves only the key when preferences are unchanged, and disconnects in two steps", async () => {
    const { api, onUpdateNamespace } = renderSpeechRow(true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "管理语音播放" }));
    expect(screen.getByLabelText("MiniMax 语音 API Key")).toHaveAttribute("placeholder", "已保存在本机，粘贴新 Key 替换");
    await user.type(screen.getByLabelText("MiniMax 语音 API Key"), "new-key");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(api["providers.setKey"]).toHaveBeenCalledWith({ provider: "speech-minimax", apiKey: "new-key" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(onUpdateNamespace).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "管理语音播放" }));
    await user.click(screen.getByRole("button", { name: "断开服务" }));
    expect(api["providers.clearKey"]).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "再点一次，清除配置" }));
    await waitFor(() => expect(api["providers.clearKey"]).toHaveBeenCalledWith({ provider: "speech-minimax" }));
    expect(await screen.findByRole("button", { name: "配置语音播放" })).toBeInTheDocument();
  });
});
