import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { QuickOpenShortcutUpdateInput } from "@actspace/shared";
import { acceleratorFromKeyboardEvent, ShortcutSettings } from "../components/settings/ShortcutSettings";
import { formatAccelerator } from "../shortcuts";
import { overrideBridge, setupBridge } from "./helpers/bridge";

afterEach(() => { vi.restoreAllMocks(); });

it.each([
  ["Win32", true, false, "Super+Shift+Space", "Win+Shift+Space"],
  ["Win32", false, true, "CommandOrControl+Shift+Space", "Ctrl+Shift+Space"],
  ["Win32", true, true, "Super+CommandOrControl+Shift+Space", "Win+Ctrl+Shift+Space"],
  ["MacIntel", true, false, "CommandOrControl+Shift+Space", "⌘⇧Space"],
  ["Linux x86_64", false, true, "CommandOrControl+Shift+Space", "Ctrl+Shift+Space"],
] as const)("%s 录制 %s Meta、%s Ctrl 时区分注册值 %s 和显示键帽", (platform, metaKey, ctrlKey, accelerator, display) => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  expect(acceleratorFromKeyboardEvent({ key: " ", metaKey, ctrlKey, shiftKey: true, altKey: false })).toBe(accelerator);
  expect(formatAccelerator(accelerator)).toBe(display);
});

it("Windows 录制 Win 组合时只提交 Electron 注册值，重新打开设置后显示 Win", async () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  const bridge = setupBridge();
  const update = vi.fn(async ({ accelerator }: QuickOpenShortcutUpdateInput) => ({
    ok: true,
    settings: { ...bridge.db.settings, shortcuts: { quickOpen: { enabled: true, accelerator, target: { kind: "automatic" } } } },
    status: { registered: true, accelerator },
  }));
  overrideBridge({ "quickOpen.updateShortcut": update });
  const saved = vi.fn();
  const view = render(<ShortcutSettings settings={bridge.db.settings} onSettingsChange={saved} />);
  const button = () => screen.getByRole("button", { name: "录制快速唤起快捷键" });
  fireEvent.click(button());
  fireEvent.keyDown(button(), { key: "Meta", metaKey: true });
  expect(update).not.toHaveBeenCalled();
  fireEvent.keyDown(button(), { key: "k", metaKey: true, altKey: true });
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(update).toHaveBeenCalledExactlyOnceWith({ accelerator: "Super+Alt+K" });
  view.unmount();
  render(<ShortcutSettings settings={saved.mock.calls[0]![0]} onSettingsChange={saved} />);
  await act(async () => {});
  expect(button()).toHaveTextContent("Win+Alt+K");
});

it("Windows 组合被系统占用时保留原快捷键，不重试 Ctrl", async () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  const bridge = setupBridge();
  const accelerator = "CommandOrControl+Shift+Space";
  const settings = { ...bridge.db.settings, shortcuts: { quickOpen: { enabled: true, accelerator, target: { kind: "automatic" as const } } } };
  const error = "快捷键已被系统或其他应用占用。";
  const update = vi.fn(async () => ({ ok: false, settings, status: { registered: true, accelerator }, error }));
  let finishLoading!: () => void;
  const loading = new Promise<void>((resolve) => { finishLoading = resolve; });
  overrideBridge({
    "quickOpen.updateShortcut": update,
    "workspaces.list": async () => { await loading; return { items: [] }; },
  });
  render(<ShortcutSettings settings={settings} onSettingsChange={() => {}} />);
  const button = screen.getByRole("button", { name: "录制快速唤起快捷键" });
  fireEvent.click(button);
  fireEvent.keyDown(button, { key: "k", metaKey: true });
  expect(await screen.findByText(error)).toBeInTheDocument();
  await act(async () => { finishLoading(); });
  expect(screen.getByText(error)).toBeInTheDocument();
  expect(update).toHaveBeenCalledExactlyOnceWith({ accelerator: "Super+K" });
  expect(button).toHaveTextContent("Ctrl+Shift+Space");
});
