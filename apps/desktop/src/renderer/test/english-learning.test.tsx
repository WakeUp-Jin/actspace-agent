import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_SPEECH_SETTINGS, type EnglishLearningState } from "@actspace/shared";
import { EnglishLearningCapability } from "../components/extensions/EnglishLearningCapability";
import { SpeechServiceRow } from "../components/settings/SpeechService";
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
          <SpeechServiceRow settingsV4={{ version: 4, revision: "one", settings: { media: { speech: { ...DEFAULT_SPEECH_SETTINGS } } } } as never} onUpdateNamespace={onUpdateNamespace} />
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
