import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AppSettings, LocalUpdateState, SessionListItem, SettingsV4Snapshot, SettingsV4UpdateInput } from "@actspace/shared";
import { SettingsPage } from "../components/settings/SettingsPage";
import { TooltipProvider } from "../components/ui/Tooltip";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/Dialog";
import { overrideBridge, setupBridge } from "./helpers/bridge";
import { extensionPlugins } from "./fixtures/extensionsFixture";

function makeSettings(over: Partial<AppSettings> = {}): AppSettings {
  const base: AppSettings = {
    version: 1,
    defaultModelId: null,
    providers: { deepseek: { hasApiKey: false }, kimi: { hasApiKey: true } },
    searchProviders: {
      zhipu: { hasApiKey: false },
      tavily: { hasApiKey: false },
      tinyfish: { hasApiKey: false },
      exa: { hasApiKey: false },
    },
    agent: {
      systemPromptPath: "/tmp/actspace/prompts/main-agent.md",
      temperature: null,
      maxTokens: null,
      disabledTools: [],
      bashAlwaysAsk: false,
    },
    skills: { disabled: [] },
  };
  return {
    ...base,
    ...over,
    providers: over.providers ? { ...base.providers, ...over.providers } : base.providers,
    agent: over.agent ? { ...base.agent, ...over.agent } : base.agent,
  };
}


function makeLocalUpdateState(over: Partial<LocalUpdateState> = {}): LocalUpdateState {
  return {
    sourceRoot: "/repo/actspace-agent",
    sourceValid: true,
    appExecutablePath: "/Applications/Actspace.app/Contents/MacOS/Actspace",
    appIsPackaged: true,
    appPath: "/Applications/Actspace.app",
    installParent: "/Applications",
    canUpdate: true,
    logPath: "/Users/test/Library/Application Support/actspace/tmp/local-update/update.log",
    running: false,
    progress: {
      phase: "idle",
      message: "尚未开始本地更新。",
    },
    ...over,
  };
}

const archivedSessions: SessionListItem[] = [
  {
    id: "session-archived-1",
    title: "Archived planning session",
    updatedAt: "2026-06-01T10:00:00.000Z",
    agentRunCount: 4,
    workspaceRoot: "/repo/actspace-agent",
    archived: true,
  },
];

/** 工具页走 v4 tools namespace：给定初始 tools 设置，返回 `settings.updateV4` 的 spy。 */
function stubToolsV4(tools: Partial<SettingsV4Snapshot["settings"]["tools"]> = {}) {
  const snapshot = {
    version: 4 as const,
    revision: "revision-1",
    settings: {
      version: 4 as const,
      general: {
        personalization: { displayName: "", responseStyle: "" },
        agentInstructions: { systemPromptPath: "/tmp/main-agent.md" },
        taskDefaults: { temperature: null, maxOutputTokens: null, chatCompactionTriggerRatio: 0.8 },
        shortcuts: { quickOpen: { enabled: true, accelerator: "CommandOrControl+Shift+Space", target: { kind: "automatic" as const } } },
      },
      models: { connections: {}, definitions: {}, installed: {}, taskBindings: { defaultChat: null, utility: null, subagentDefaultModel: null } },
      tools: { disabledTools: [], bash: { alwaysAsk: false }, searchProviders: {}, ...tools },
      media: { imageGeneration: { baseUrl: "https://www.duckcoding.ai/v1", model: "gpt-image-2" }, imageInspection: { modelKey: "openrouter:openai/gpt-5.6-luna" as const } },
      skills: { disabled: [] },
      subagents: { routes: {} },
      activity: { usage: { range: "30d" as const, activeTab: "requests" as const, tokenView: "type" as const, timeView: "phase" as const, trendMetric: "tokens" as const, heatMetric: "sessions" as const } },
    },
  } as SettingsV4Snapshot;
  let current = snapshot;
  const updateSettingsV4 = vi.fn(async (input?: SettingsV4UpdateInput) => {
    const patch = input?.namespace === "tools" ? input.patch : {};
    current = { ...current, revision: `${current.revision}+`, settings: { ...current.settings, tools: { ...current.settings.tools, ...patch } } };
    return { ok: true as const, snapshot: current };
  });
  overrideBridge({ "settings.getV4": vi.fn(async () => current), "settings.updateV4": updateSettingsV4 });
  return updateSettingsV4;
}

function renderSettingsPage(props: Parameters<typeof SettingsPage>[0] = { onBack: () => {} }) {
  return render(
    <TooltipProvider delayDuration={0}>
      <SettingsPage {...props} />
    </TooltipProvider>,
  );
}

describe("SettingsPage", () => {
  it.each([true, false])("respects an existing modal=%s dialog when settings mounts", async (modal) => {
    const view = (showSettings: boolean) => (
      <TooltipProvider delayDuration={0}>
        <Dialog open modal={modal}>
          <DialogContent>
            <DialogTitle>Existing layer</DialogTitle>
            <button type="button">Layer action</button>
          </DialogContent>
        </Dialog>
        {showSettings && <SettingsPage onBack={() => {}} initialSection="appearance" />}
      </TooltipProvider>
    );
    const { rerender } = render(view(false));
    const action = await screen.findByRole("button", { name: "Layer action" });
    await waitFor(() => expect(action).toHaveFocus());
    rerender(view(true));
    await waitFor(() => expect(modal ? action : screen.getByTestId("settings-page-shell")).toHaveFocus());
  });

  it("leaves settings on an unconsumed Escape even when opened without a mouse", async () => {
    const onBack = vi.fn();
    renderSettingsPage({ onBack, initialSection: "appearance" });
    await screen.findByTestId("settings-page-shell");
    await userEvent.keyboard("{Escape}");
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("returns focus after cancelling an inline edit so the next Escape leaves settings", async () => {
    stubToolsV4();
    const onBack = vi.fn();
    renderSettingsPage({ onBack });
    const edit = await screen.findByRole("button", { name: "编辑显示名称" });
    await userEvent.click(edit);
    await userEvent.type(screen.getByRole("textbox", { name: "显示名称" }), "临时名称");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "显示名称" })).not.toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();
    await waitFor(() => expect(edit).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  const getSettings = vi.fn(async () => makeSettings());
  const updateSettings = vi.fn(async (input) => makeSettings(input as Partial<AppSettings>));
  const readAgentSystemPrompt = vi.fn(async () => ({
    path: "/tmp/actspace/prompts/main-agent.md",
    content: "Default main agent prompt",
  }));
  const writeAgentSystemPrompt = vi.fn(async (input: { content: string }) => ({
    path: "/tmp/actspace/prompts/main-agent.md",
    content: input.content,
  }));
  const setProviderKey = vi.fn(async () => ({ ok: true }));
  const clearProviderKey = vi.fn(async () => ({ ok: true }));
  const listUsableModels = vi.fn(async () => ({ models: [] }));
  const updateImageGeneration = vi.fn(async () => ({ ok: true as const }));
  const getLocalUpdateState = vi.fn(async () => makeLocalUpdateState());
  const selectLocalUpdateSource = vi.fn(async () => ({ canceled: false, state: makeLocalUpdateState({ sourceRoot: "/repo/new" }) }));
  const startLocalUpdate = vi.fn(async () => ({
    ok: true,
    state: makeLocalUpdateState({
      running: true,
      canUpdate: false,
      progress: {
        phase: "building",
        message: "正在从源码构建 Actspace.app…",
        startedAt: "2026-06-04T15:00:00.000Z",
        updatedAt: "2026-06-04T15:00:01.000Z",
      },
    }),
  }));
  const listSessions = vi.fn(async (input?: { archived?: boolean }) => (input?.archived ? archivedSessions : []));
  const archiveSession = vi.fn(async () => ({ ok: true }));
  const listWorkspaces = vi.fn(async () => ({ version: 1 as const, items: [] }));
  const getQuickOpenShortcutStatus = vi.fn(async () => ({
    registered: true,
    accelerator: "CommandOrControl+Shift+Space",
  }));
  const updateQuickOpenShortcut = vi.fn(async (input: { enabled?: boolean }) => {
    const settings = makeSettings({
      shortcuts: {
        quickOpen: {
          enabled: input.enabled ?? true,
          accelerator: "CommandOrControl+Shift+Space",
          target: { kind: "automatic" },
        },
      },
    });
    return {
      ok: true as const,
      settings,
      status: { registered: input.enabled ?? true, accelerator: "CommandOrControl+Shift+Space" },
    };
  });
  const setUiZoom = vi.fn();
  const setNativeTheme = vi.fn();

  beforeEach(() => {
    getSettings.mockReset();
    getSettings.mockImplementation(async () => makeSettings());
    updateSettings.mockClear();
    readAgentSystemPrompt.mockClear();
    writeAgentSystemPrompt.mockClear();
    setProviderKey.mockClear();
    clearProviderKey.mockClear();
    listUsableModels.mockClear();
    updateImageGeneration.mockClear();
    getLocalUpdateState.mockReset();
    selectLocalUpdateSource.mockClear();
    startLocalUpdate.mockReset();
    listSessions.mockClear();
    archiveSession.mockClear();
    listWorkspaces.mockClear();
    getQuickOpenShortcutStatus.mockClear();
    updateQuickOpenShortcut.mockClear();
    setUiZoom.mockClear();
    setNativeTheme.mockClear();
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    getLocalUpdateState.mockImplementation(async () => makeLocalUpdateState());
    startLocalUpdate.mockImplementation(async () => ({
      ok: true,
      state: makeLocalUpdateState({
        running: true,
        canUpdate: false,
        progress: {
          phase: "building",
          message: "正在从源码构建 Actspace.app…",
          startedAt: "2026-06-04T15:00:00.000Z",
          updatedAt: "2026-06-04T15:00:01.000Z",
        },
      }),
    }));
    setupBridge({
      "settings.get": getSettings,
      "settings.update": updateSettings,
      "settings.readSystemPrompt": readAgentSystemPrompt,
      "settings.writeSystemPrompt": writeAgentSystemPrompt,
      "providers.setKey": setProviderKey,
      "providers.clearKey": clearProviderKey,
      "models.listUsable": listUsableModels,
      "settings.updateImageGeneration": updateImageGeneration,
      "updates.getState": getLocalUpdateState,
      "updates.selectSource": selectLocalUpdateSource,
      "updates.start": startLocalUpdate,
      "sessions.list": listSessions,
      "sessions.archive": archiveSession,
      "workspaces.list": listWorkspaces,
      "quickOpen.getShortcutStatus": getQuickOpenShortcutStatus,
      "quickOpen.updateShortcut": updateQuickOpenShortcut,
      "appearance.setUiZoom": setUiZoom,
      "appearance.setNativeTheme": setNativeTheme,
      // 浏览器工具组与语音设置跟随插件是否已加载。
      "plugins.list": async () => extensionPlugins({ "browser-tools": { loaded: true, enabled: true }, "english-learning": { loaded: true, enabled: true } }),
    });
  });

  it("loads settings and renders the general section by default", async () => {
    renderSettingsPage();
    expect(await screen.findByRole("heading", { name: "通用", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "搜索与网页读取" })).toBeInTheDocument();
    expect(screen.getByText("偏好")).toBeInTheDocument();
    expect(screen.getByText("能力")).toBeInTheDocument();
    expect(screen.getByText("活动")).toBeInTheDocument();
    expect(screen.getByText("系统")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "通用" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "模型" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "扩展" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Skills" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "插件" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "服务商" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "智能体" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "快捷键" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "更新" })).toBeInTheDocument();
    expect(screen.queryByLabelText("界面语言")).not.toBeInTheDocument();
    expect(getLocalUpdateState).not.toHaveBeenCalled();
  });

  it("shows the quick open shortcut section and persists its enabled state", async () => {
    renderSettingsPage();
    await userEvent.click(await screen.findByRole("button", { name: "通用" }));
    const toggle = await screen.findByRole("switch", { name: "启用快速唤起" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("button", { name: "录制快速唤起快捷键" })).toHaveTextContent("Ctrl+Shift+Space");

    await userEvent.click(toggle);

    expect(updateQuickOpenShortcut).toHaveBeenCalledWith({ enabled: false });
  });

  it("身份偏好通过 v4 general namespace 局部提交并携带 revision", async () => {
    const snapshot: SettingsV4Snapshot = {
      version: 4,
      revision: "revision-1",
      settings: {
        version: 4,
        general: {
          personalization: { displayName: "", responseStyle: "" },
          agentInstructions: { systemPromptPath: "/tmp/main-agent.md" },
          taskDefaults: { temperature: null, maxOutputTokens: null, chatCompactionTriggerRatio: 0.8 },
          shortcuts: {
            quickOpen: {
              enabled: true,
              accelerator: "CommandOrControl+Shift+Space",
              target: { kind: "automatic" },
            },
          },
        },
        models: { connections: {}, definitions: {}, installed: {}, taskBindings: { defaultChat: null, utility: null, subagentDefaultModel: null } },
        tools: { disabledTools: [], bash: { alwaysAsk: false }, searchProviders: {} },
        media: { imageGeneration: { baseUrl: "https://www.duckcoding.ai/v1", model: "gpt-image-2" } },
        skills: { disabled: [] },
        subagents: { routes: {} },
        activity: { usage: { range: "30d", activeTab: "requests", tokenView: "type", timeView: "phase", trendMetric: "tokens", heatMetric: "sessions" } },
      },
    };
    const getSettingsV4 = vi.fn(async () => snapshot);
    const updateSettingsV4 = vi.fn(async () => ({ ok: true as const, snapshot: { ...snapshot, revision: "revision-2" } }));
    overrideBridge({ "settings.getV4": getSettingsV4 });
    overrideBridge({ "settings.updateV4": updateSettingsV4 });

    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });
    await userEvent.click(screen.getByRole("button", { name: "编辑显示名称" }));
    const displayName = screen.getByLabelText("显示名称");
    await userEvent.type(displayName, "Jin");
    await userEvent.click(screen.getByRole("button", { name: "保存显示名称" }));

    await waitFor(() => {
      expect(updateSettingsV4).toHaveBeenCalledWith({
        namespace: "general",
        patch: { personalization: { displayName: "Jin", responseStyle: "" } },
        expectedRevision: "revision-1",
      });
    });
  });

  it("生成参数失焦即保存，超出范围时在行内提示且不提交", async () => {
    const snapshot = {
      version: 4 as const,
      revision: "revision-1",
      settings: {
        version: 4 as const,
        general: {
          personalization: { displayName: "", responseStyle: "" },
          agentInstructions: { systemPromptPath: "/tmp/main-agent.md" },
          taskDefaults: { temperature: null, maxOutputTokens: null, chatCompactionTriggerRatio: 0.8 },
          shortcuts: { quickOpen: { enabled: true, accelerator: "CommandOrControl+Shift+Space", target: { kind: "automatic" as const } } },
        },
        models: { connections: {}, definitions: {}, installed: {}, taskBindings: { defaultChat: null, utility: null, subagentDefaultModel: null } },
        tools: { disabledTools: [], bash: { alwaysAsk: false }, searchProviders: {} },
        media: { imageGeneration: { baseUrl: "https://www.duckcoding.ai/v1", model: "gpt-image-2" }, imageInspection: { modelKey: "openrouter:openai/gpt-5.6-luna" as const } },
        skills: { disabled: [] },
        subagents: { routes: {} },
        activity: { usage: { range: "30d" as const, activeTab: "requests" as const, tokenView: "type" as const, timeView: "phase" as const, trendMetric: "tokens" as const, heatMetric: "sessions" as const } },
      },
    } as SettingsV4Snapshot;
    const updateSettingsV4 = vi.fn(async () => ({ ok: true as const, snapshot: { ...snapshot, revision: "revision-2" } }));
    overrideBridge({ "settings.getV4": vi.fn(async () => snapshot) });
    overrideBridge({ "settings.updateV4": updateSettingsV4 });

    renderSettingsPage();
    const temperature = await screen.findByLabelText("默认温度");
    await waitFor(() => expect(temperature).toBeEnabled());
    await userEvent.type(temperature, "3");
    await userEvent.tab();
    expect(await screen.findByText("温度需在 0–2 之间；留空使用模型默认值。")).toBeInTheDocument();
    expect(updateSettingsV4).not.toHaveBeenCalled();

    await userEvent.clear(temperature);
    await userEvent.type(temperature, "0.4");
    await userEvent.tab();
    await waitFor(() => {
      expect(updateSettingsV4).toHaveBeenCalledWith({
        namespace: "general",
        patch: { taskDefaults: { temperature: 0.4, maxOutputTokens: null, chatCompactionTriggerRatio: 0.8 } },
        expectedRevision: "revision-1",
      });
    });
    expect(screen.getByRole("status")).toHaveTextContent("已保存");
  });

  it("keeps settings navigation independently scrollable if the last entries do not fit", async () => {
    renderSettingsPage();
    expect(await screen.findByRole("heading", { name: "通用", level: 2 })).toBeInTheDocument();

    expect(screen.getByTestId("settings-page-shell")).toHaveClass("h-screen", "overflow-hidden");
    expect(screen.getByRole("navigation", { name: "设置导航" })).toHaveClass("overflow-y-auto");
    expect(screen.getByRole("main", { name: "设置内容" })).toHaveClass("overflow-y-auto");
  });

  it("Windows 的 PowerShell 工具偏好可独立关闭和恢复，不更改 Bash 审批或其他工具", async () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    try {
      const update = stubToolsV4({ disabledTools: ["bash", "grep"], bash: { alwaysAsk: true } });
      renderSettingsPage();
      await userEvent.click(await screen.findByRole("button", { name: "工具" }));
      const powerShell = await screen.findByRole("switch", { name: "PowerShell 终端" });
      expect(screen.queryByText(/本机 Windows.*PowerShell 7.*5\.1/)).not.toBeInTheDocument();
      expect(powerShell).toHaveAttribute("aria-checked", "true");
      expect(screen.queryByRole("switch", { name: "Bash 终端" })).not.toBeInTheDocument();
      expect(screen.queryByRole("switch", { name: /执行前确认/ })).not.toBeInTheDocument();
      await userEvent.click(powerShell);
      await waitFor(() => expect(powerShell).toHaveAttribute("aria-checked", "false"));
      expect(update.mock.calls[0]?.[0]?.patch).toEqual({ disabledTools: ["bash", "grep", "pwsh"] });
      await userEvent.click(powerShell);
      await waitFor(() => expect(powerShell).toHaveAttribute("aria-checked", "true"));
      expect(update.mock.calls[1]?.[0]?.patch).toEqual({ disabledTools: ["bash", "grep"] });
      expect(screen.queryByRole("switch", { name: /Bash/ })).not.toBeInTheDocument();
    } finally { platform.mockRestore(); }
  });

  it.each(["MacIntel", "Linux x86_64"])("在 %s 上只显示 Bash 终端偏好", async (host) => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue(host);
    try {
      stubToolsV4();
      renderSettingsPage();
      await userEvent.click(await screen.findByRole("button", { name: "工具" }));
      expect(await screen.findByRole("switch", { name: "Bash 终端" })).toBeInTheDocument();
      expect(screen.queryByRole("switch", { name: "PowerShell 终端" })).not.toBeInTheDocument();
      expect(screen.getByRole("switch", { name: "执行前确认" })).toBeEnabled();
    } finally { platform.mockRestore(); }
  });

  it("toggling 执行前确认 writes bash.alwaysAsk into the v4 tools namespace", async () => {
    const updateSettingsV4 = stubToolsV4();
    renderSettingsPage();
    await userEvent.click(await screen.findByRole("button", { name: "工具" }));
    const toggle = await screen.findByRole("switch", { name: "执行前确认" });
    await userEvent.click(toggle);
    await waitFor(() => {
      expect(updateSettingsV4).toHaveBeenCalledWith(expect.objectContaining({ namespace: "tools", patch: { bash: { alwaysAsk: true } } }));
    });
  });

  it("文档解析: no key shows the warning yet stays clickable and saves deepseekDocumentEnabled", async () => {
    const updateSettingsV4 = stubToolsV4();
    renderSettingsPage();
    await userEvent.click(await screen.findByRole("button", { name: "工具" }));
    const toggle = await screen.findByRole("switch", { name: "文档解析" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).not.toBeDisabled();
    expect(screen.getByText("尚未连接 DeepSeek，文档由本机 Python 提取。")).toBeInTheDocument();
    await userEvent.click(toggle);
    await waitFor(() => {
      expect(updateSettingsV4).toHaveBeenCalledWith(expect.objectContaining({ namespace: "tools", patch: { deepseekDocumentEnabled: true } }));
    });
  });

  it("文档解析: with a DeepSeek key shows the price and sits after 图片分析 in the 媒体 group", async () => {
    overrideBridge({ "settings.get": vi.fn(async () => makeSettings({ providers: { deepseek: { hasApiKey: true } } as AppSettings["providers"] })) });
    stubToolsV4({ deepseekDocumentEnabled: true });
    renderSettingsPage();
    await userEvent.click(await screen.findByRole("button", { name: "工具" }));
    const toggle = await screen.findByRole("switch", { name: "文档解析" });
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    expect(screen.getByText("文档将发送至 DeepSeek · ¥0.0015 / 页")).toBeInTheDocument();
    const switches = screen.getAllByRole("switch").map(item => item.getAttribute("aria-label"));
    expect(switches.indexOf("文档解析")).toBe(switches.indexOf("图片分析") + 1);
  });

  it("文档解析 is disabled when settings are not writable", async () => {
    overrideBridge({ "settings.getV4": vi.fn(async () => null) });
    renderSettingsPage();
    await userEvent.click(await screen.findByRole("button", { name: "工具" }));
    expect(await screen.findByRole("switch", { name: "文档解析" })).toBeDisabled();
  });

  it("disables 执行前确认 while the Bash tool is off", async () => {
    stubToolsV4({ disabledTools: ["bash"] });
    renderSettingsPage();
    await userEvent.click(await screen.findByRole("button", { name: "工具" }));
    expect(await screen.findByRole("switch", { name: "执行前确认" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "Bash 终端" })).toHaveAttribute("aria-checked", "false");
  });

  it("Windows 便携版不引导用户选择 macOS 源码或安装目标", async () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    try {
      renderSettingsPage();
      await userEvent.click(await screen.findByRole("button", { name: "更新" }));
      expect(await screen.findByText("Windows 便携版")).toBeInTheDocument();
      expect(screen.queryByText(/解压新版/)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "选择目录" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "构建并更新" })).not.toBeInTheDocument();
      expect(screen.queryByText(/Actspace\.app/)).not.toBeInTheDocument();
    } finally { platform.mockRestore(); }
  });

  it("本地更新分区可选择源码目录并启动更新", async () => {
    getLocalUpdateState
      .mockResolvedValueOnce(makeLocalUpdateState())
      .mockResolvedValue(makeLocalUpdateState({
        running: true,
        canUpdate: false,
        progress: {
          phase: "building",
          message: "正在从源码构建 Actspace.app…",
          startedAt: "2026-06-04T15:00:00.000Z",
          updatedAt: "2026-06-04T15:00:01.000Z",
        },
      }));

    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });

    await userEvent.click(screen.getByRole("button", { name: "更新" }));

    expect(await screen.findByText("/repo/actspace-agent")).toBeInTheDocument();
    expect(screen.getByText("/Applications/Actspace.app")).toBeInTheDocument();
    expect(screen.getByText("当前进程：/Applications/Actspace.app/Contents/MacOS/Actspace")).toBeInTheDocument();
    expect(screen.getByText("Electron packaged：是")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "选择目录" }));
    await waitFor(() => {
      expect(selectLocalUpdateSource).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText("/repo/new")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "构建并更新" }));
    await waitFor(() => {
      expect(startLocalUpdate).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText("本地更新已启动，正在构建。")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "本地更新进度" })).toBeInTheDocument();
    const progressMessage = screen.getByText("正在从源码构建 Actspace.app…");
    expect(progressMessage).toBeInTheDocument();
    expect(progressMessage.parentElement).toHaveClass("flex-wrap");
    expect(progressMessage.parentElement?.querySelector("h3")).toHaveTextContent("本地更新");
    expect(progressMessage.parentElement?.previousElementSibling).not.toHaveClass("bg-operational-soft");
    expect(screen.getByText("构建完成后将退出并重启。")).toBeInTheDocument();
  });

  it("本地更新弹窗可显示失败状态并关闭", async () => {
    startLocalUpdate.mockResolvedValueOnce({
      ok: true,
      state: makeLocalUpdateState({
        running: true,
        canUpdate: false,
        progress: {
          phase: "building",
          message: "正在从源码构建 Actspace.app…",
          startedAt: "2026-06-04T15:00:00.000Z",
          updatedAt: "2026-06-04T15:00:01.000Z",
        },
      }),
    });
    getLocalUpdateState
      .mockResolvedValueOnce(makeLocalUpdateState())
      .mockResolvedValueOnce(makeLocalUpdateState({
        running: false,
        canUpdate: true,
        progress: {
          phase: "failed",
          message: "未找到 pnpm，请确认 Homebrew 路径已加入环境。",
          startedAt: "2026-06-04T15:00:00.000Z",
          updatedAt: "2026-06-04T15:00:02.000Z",
          finishedAt: "2026-06-04T15:00:02.000Z",
        },
      }));

    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });
    await userEvent.click(screen.getByRole("button", { name: "更新" }));
    await userEvent.click(await screen.findByRole("button", { name: "构建并更新" }));

    expect(await screen.findByText("未找到 pnpm，请确认 Homebrew 路径已加入环境。")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog", { name: "本地更新进度" })).not.toBeInTheDocument();
  });

  it("未配置的图片生成行只有「配置」，没有开关；保存首次配置后自动启用", async () => {
    getSettings.mockResolvedValue(makeSettings({
      imageGeneration: { hasApiKey: false, baseUrl: "https://www.duckcoding.ai/v1", model: "gpt-image-2" },
    }));
    // 保存成功后设置页会重新读取，这时 Key 已存在。
    updateImageGeneration.mockImplementationOnce(async () => {
      getSettings.mockResolvedValue(makeSettings({
        imageGeneration: { hasApiKey: true, baseUrl: "https://www.duckcoding.ai/v1", model: "gpt-image-2" },
      }));
      return { ok: true as const };
    });
    const updateSettingsV4 = stubToolsV4({ disabledTools: ["generate_image"] });
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });
    await userEvent.click(screen.getByRole("button", { name: "工具" }));
    expect(await screen.findByRole("heading", { name: "媒体", level: 3 })).toBeInTheDocument();

    const configure = screen.getByRole("button", { name: "配置图片生成" });
    expect(configure).toHaveTextContent("配置");
    expect(screen.queryByRole("switch", { name: "图片生成" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "管理图片生成" })).not.toBeInTheDocument();
    expect(screen.queryByText(/才能使用图片生成工具/)).not.toBeInTheDocument();

    await userEvent.click(configure);
    expect(screen.getByRole("dialog", { name: "图片生成" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Base URL")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "高级设置" }));
    expect(screen.getByLabelText("Base URL")).toHaveValue("https://www.duckcoding.ai/v1");
    expect(screen.getByLabelText("模型名称")).toHaveValue("gpt-image-2");
    await userEvent.type(screen.getByLabelText("图片生成服务 API Key"), "sk-image-test");
    await userEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => {
      expect(updateImageGeneration).toHaveBeenCalledWith({ apiKey: "sk-image-test", baseUrl: "https://www.duckcoding.ai/v1", model: "gpt-image-2" });
    });
    // 首次保存成功：generate_image 从 disabledTools 移除。
    await waitFor(() => {
      expect(updateSettingsV4).toHaveBeenCalledWith(expect.objectContaining({ namespace: "tools", patch: { disabledTools: [] } }));
    });
    expect(await screen.findByRole("switch", { name: "图片生成" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "管理图片生成" })).toBeInTheDocument();
  });

  it("已配置的图片服务不回显 Key，开关写入 disabledTools，并可从弹窗两步断开", async () => {
    getSettings.mockResolvedValue(makeSettings({
      imageGeneration: { hasApiKey: true, baseUrl: "https://www.duckcoding.ai/v1", model: "gpt-image-2" },
    }));
    const updateSettingsV4 = stubToolsV4();
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });
    await userEvent.click(screen.getByRole("button", { name: "工具" }));
    expect(await screen.findByText("gpt-image-2 · www.duckcoding.ai")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "配置图片生成" })).not.toBeInTheDocument();

    const toggle = screen.getByRole("switch", { name: "图片生成" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await userEvent.click(toggle);
    await waitFor(() => {
      expect(updateSettingsV4).toHaveBeenCalledWith(expect.objectContaining({ namespace: "tools", patch: { disabledTools: ["generate_image"] } }));
    });

    await userEvent.click(screen.getByRole("button", { name: "管理图片生成" }));
    expect(screen.getByText("API Key 已安全保存")).toBeInTheDocument();
    expect(screen.queryByLabelText("图片生成服务 API Key")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "更换 Key" }));
    expect(screen.getByLabelText("图片生成服务 API Key")).toHaveAttribute("placeholder", "输入新 Key；留空保持现有 Key");

    await userEvent.click(screen.getByRole("button", { name: "断开服务" }));
    expect(clearProviderKey).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "再点一次，清除配置" }));
    await waitFor(() => {
      expect(clearProviderKey).toHaveBeenCalledWith({ provider: "image-generation" });
    });
  });

  it("disabling a tool writes it into disabledTools", async () => {
    const updateSettingsV4 = stubToolsV4();
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });

    await userEvent.click(screen.getByRole("button", { name: "工具" }));
    const readToggle = await screen.findByRole("switch", { name: "读取文件" });
    expect(readToggle).toHaveAttribute("aria-checked", "true");

    await userEvent.click(readToggle);
    await waitFor(() => {
      expect(updateSettingsV4).toHaveBeenCalledWith(expect.objectContaining({ namespace: "tools", patch: { disabledTools: ["read_file"] } }));
    });
  });

  it("groups browser tools behind one master switch and collapsed advanced settings", async () => {
    const updateSettingsV4 = stubToolsV4();
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });

    await userEvent.click(screen.getByRole("button", { name: "工具" }));
    expect(screen.getByRole("switch", { name: "浏览器" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("switch", { name: "截图与鼠标键盘操作" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "浏览器高级设置" }));
    expect(screen.getByRole("switch", { name: "截图与鼠标键盘操作" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "允许上传本地文件" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("switch", { name: "浏览器" }));
    await waitFor(() => {
      expect(updateSettingsV4).toHaveBeenCalledWith(expect.objectContaining({ namespace: "tools", patch: { disabledTools: ["browser"] } }));
    });
    expect(screen.getByRole("switch", { name: "截图与鼠标键盘操作" })).toBeDisabled();
  });

  it("editing 主 Agent 系统提示词 saves it through the prompt file", async () => {
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });

    await userEvent.click(screen.getByRole("button", { name: "通用" }));
    await userEvent.click(screen.getByRole("button", { name: "编辑 Agent 指令" }));
    const promptInput = await screen.findByLabelText("主 Agent 自定义系统提示词");
    expect(promptInput).toHaveValue("Default main agent prompt");

    await userEvent.clear(promptInput);
    await userEvent.type(promptInput, "Use short Chinese answers.");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(writeAgentSystemPrompt).toHaveBeenCalledWith({ content: "Use short Chinese answers." });
    });
    expect(updateSettings).not.toHaveBeenCalledWith(expect.objectContaining({ agent: expect.anything() }));
  });

  it("separates provider connection state from model task selection", async () => {
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });

    await userEvent.click(screen.getByRole("button", { name: "模型" }));
    expect(await screen.findByRole("heading", { name: "模型", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "用途", level: 3 })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "模型连接", level: 3 })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "联网搜索", level: 3 })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: /^DeepSeek/ }));
    expect(await screen.findByRole("button", { name: "删除" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "工具" }));
    expect(await screen.findByRole("heading", { name: "工具", level: 2 })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "联网", level: 3 })).not.toBeInTheDocument();
    expect(screen.queryByText("智谱 Web Search")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "搜索与网页读取" }));
    expect(await screen.findByRole("heading", { name: "搜索与网页读取", level: 2 })).toBeInTheDocument();
    expect(screen.getByText("智谱 Web Search")).toBeInTheDocument();
    // 通用页不再选模型，只留去「模型」的入口。
    await userEvent.click(screen.getByRole("button", { name: "通用" }));
    await userEvent.click(await screen.findByRole("button", { name: "前往模型设置用途模型" }));
    expect(await screen.findByRole("heading", { name: "模型", level: 2 })).toBeInTheDocument();
  });
  it("keeps one page h2 and uses h3 for settings groups", async () => {
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });
    const main = screen.getByRole("main", { name: "设置内容" });

    const assertHeadingContract = async (section: string, pageTitle: string, groupTitles: string[], level: 3 | 4 = 3) => {
      await userEvent.click(screen.getByRole("button", { name: section }));
      expect(main.querySelectorAll("h2")).toHaveLength(1);
      expect(main.querySelector("h2")).toHaveTextContent(pageTitle);
      for (const title of groupTitles) {
        expect(within(main).getByRole("heading", { name: title, level })).toBeInTheDocument();
      }
    };

    await assertHeadingContract("通用", "通用", ["个人偏好", "Agent 指令", "模型与生成", "快捷键"]);
    expect(within(main).queryByRole("heading", { name: "媒体" })).not.toBeInTheDocument();
    expect(within(main).queryByRole("heading", { name: "语音播放" })).not.toBeInTheDocument();
    await assertHeadingContract("模型", "模型", ["用途", "模型连接"]);
    await assertHeadingContract("搜索与网页读取", "搜索与网页读取", ["搜索通道", "网页读取"]);
    await assertHeadingContract("工具", "工具", ["媒体", "代码库", "终端", "浏览器", "显示"]);
    await assertHeadingContract("外观", "外观", ["主题", "强调色", "字体与字号", "精灵"]);
    expect(within(main).queryByRole("heading", { name: "工具总览" })).not.toBeInTheDocument();
    expect(within(main).queryByRole("heading", { name: "联网搜索" })).not.toBeInTheDocument();
  });

  it("keeps a single page h2 across the remaining settings routes", async () => {
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });
    const main = screen.getByRole("main", { name: "设置内容" });
    for (const [section, title] of [
      ["归档", "归档"],
      ["更新", "更新"],
    ] as const) {
      await userEvent.click(screen.getByRole("button", { name: section }));
      await waitFor(() => expect(main.querySelector("h2")).toHaveTextContent(title));
      expect(main.querySelectorAll("h2")).toHaveLength(1);
    }

    expect(screen.queryByRole("button", { name: "子 Agent" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "扩展管理" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Skill 管理" })).not.toBeInTheDocument();
  });

  it("工具页的图片分析「⋯」跳到「模型」页并定位到看图用途行", async () => {
    stubToolsV4();
    renderSettingsPage();
    await userEvent.click(await screen.findByRole("button", { name: "工具" }));
    const toggle = await screen.findByRole("switch", { name: "图片分析" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("button", { name: "配置图片分析" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "管理图片分析" }));
    expect(await screen.findByRole("heading", { name: "模型", level: 2 })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "看图模型" })).toBeInTheDocument();
    const row = document.getElementById("purpose-vision");
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByRole("button", { name: "看图模型" })).toBeInTheDocument();
  });

  it("focusSpeech 把设置页带到工具页并自动打开语音播放弹窗", async () => {
    stubToolsV4();
    overrideBridge({ "englishLearning.getState": vi.fn(async () => ({ enabled: false, targetSessionId: null, revision: 0, promptStatus: "off", speechStatus: "unconfigured", queuedSegments: 0, hasApiKey: false, error: null, notice: null })) });
    renderSettingsPage({ onBack: () => {}, initialSection: "tools", focusSpeech: true });
    expect(await screen.findByRole("dialog", { name: "语音播放 · MiniMax" })).toBeInTheDocument();
  });

  it("能力分组的顺序是 模型、工具、搜索与网页读取、Agent 服务器、渠道、自进化，且没有子 Agent", async () => {
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });
    const nav = screen.getByRole("navigation", { name: "设置导航" });
    const labels = within(nav).getAllByRole("button").map((button) => button.textContent?.trim());
    const order = ["模型", "工具", "搜索与网页读取", "Agent 服务器", "渠道", "自进化"].map((label) => labels.findIndex((item) => item?.startsWith(label)));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(labels.some((item) => item?.startsWith("子 Agent"))).toBe(false);
  });

  it("归档分区的「会话」组加载归档列表并支持恢复", async () => {
    const onArchivedSessionsChange = vi.fn();
    renderSettingsPage({ onBack: () => {}, onArchivedSessionsChange });
    await screen.findByRole("heading", { name: "通用", level: 2 });

    await userEvent.click(screen.getByRole("button", { name: "归档" }));

    expect(await screen.findByText("Archived planning session")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "会话", level: 3 })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "会话列表" })).not.toBeInTheDocument();
    expect(screen.getByText("4 次运行")).toBeInTheDocument();
    expect(listSessions).toHaveBeenCalledWith({ archived: true });

    await userEvent.click(screen.getByRole("button", { name: "恢复" }));

    await waitFor(() => {
      expect(archiveSession).toHaveBeenCalledWith({ sessionId: "session-archived-1", archived: false });
      expect(onArchivedSessionsChange).toHaveBeenCalledTimes(1);
    });
  });

  it("归档分区显示空状态", async () => {
    listSessions.mockImplementation(async () => []);
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });

    await userEvent.click(screen.getByRole("button", { name: "归档" }));

    expect(await screen.findByText("暂无归档会话")).toBeInTheDocument();
  });

  it("外观分区可改字体与字号并持久化", async () => {
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });

    await userEvent.click(screen.getByRole("button", { name: "外观" }));

    await userEvent.click(await screen.findByLabelText("界面字体"));
    await userEvent.click(await screen.findByRole("option", { name: "阅读衬线" }));
    expect(document.documentElement.style.getPropertyValue("--act-font-ui")).toContain("Georgia");
    expect(localStorage.getItem("actspace.appearance.v1")).toContain("serif-reading");

    await userEvent.click(screen.getByRole("button", { name: "代码字号增大" }));
    expect(document.documentElement.style.getPropertyValue("--act-font-mono-size")).toBe("14px");

    await userEvent.click(screen.getByRole("button", { name: "界面字号增大" }));
    expect(localStorage.getItem("actspace.appearance.v1")).toContain('"uiFontSize":15');
    expect(setUiZoom).toHaveBeenCalledWith(15 / 14);
  });

  it("外观分区的精灵模式默认关，打开后持久化", async () => {
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });

    await userEvent.click(screen.getByRole("button", { name: "外观" }));
    const toggle = await screen.findByRole("switch", { name: "精灵模式" });
    expect(toggle).toHaveAttribute("aria-checked", "false");

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(localStorage.getItem("actspace.appearance.v1")).toContain('"spriteMode":true');
  });

  it("外观字号步进器图标按钮有可读 tooltip", async () => {
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });

    await userEvent.click(screen.getByRole("button", { name: "外观" }));
    const increaseButton = screen.getByRole("button", { name: "代码字号增大" });

    await userEvent.hover(increaseButton);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("增大 代码字号");
  });

  it("外观分区切换主题写 data-theme、同步原生主题并持久化", async () => {
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });

    await userEvent.click(screen.getByRole("button", { name: "外观" }));

    await userEvent.click(await screen.findByRole("radio", { name: "深色" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(setNativeTheme).toHaveBeenCalledWith("dark");
    expect(localStorage.getItem("actspace.appearance.v1")).toContain('"theme":"dark"');

    await userEvent.click(screen.getByRole("radio", { name: "跟随系统" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("system");
    expect(setNativeTheme).toHaveBeenCalledWith("system");
  });

  it("外观分区切换强调色写 data-accent、持久化，并支持方向键", async () => {
    renderSettingsPage();
    await screen.findByRole("heading", { name: "通用", level: 2 });

    await userEvent.click(screen.getByRole("button", { name: "外观" }));

    const group = await screen.findByRole("radiogroup", { name: "强调色" });
    const options = within(group).getAllByRole("radio");
    expect(options.map((option) => option.getAttribute("aria-label"))).toEqual(["默认", "蓝", "紫", "粉", "橙"]);
    expect(within(group).getByRole("radio", { name: "默认" })).toHaveAttribute("aria-checked", "true");
    // 单选组只有当前项进入 Tab 序列。
    expect(options.filter((option) => option.tabIndex === 0)).toHaveLength(1);

    await userEvent.click(within(group).getByRole("radio", { name: "蓝" }));
    expect(document.documentElement.getAttribute("data-accent")).toBe("blue");
    expect(localStorage.getItem("actspace.appearance.v1")).toContain('"accentPalette":"blue"');
    // 强调色与明暗独立，且不驱动原生 chrome：nativeTheme 只收到主题三态。
    for (const [mode] of setNativeTheme.mock.calls) expect(["light", "dark", "system"]).toContain(mode);

    await userEvent.keyboard("{ArrowRight}");
    const purple = within(group).getByRole("radio", { name: "紫" });
    expect(purple).toHaveAttribute("aria-checked", "true");
    expect(purple).toHaveFocus();
    expect(document.documentElement.getAttribute("data-accent")).toBe("purple");

    await userEvent.keyboard("{End}");
    expect(within(group).getByRole("radio", { name: "橙" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    expect(within(group).getByRole("radio", { name: "默认" })).toHaveFocus();
    expect(document.documentElement.getAttribute("data-accent")).toBe("default");
  });
});
