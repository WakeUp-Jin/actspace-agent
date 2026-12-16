import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ExtensionsPage } from "../components/extensions/ExtensionsPage";
import { extensionsSettings, extensionSkills, extensionBrowserStatus, extensionPlugins } from "./fixtures/extensionsFixture";
import { overrideBridge, setupBridge } from "./helpers/bridge";

describe("ExtensionsPage", () => {
  const updateSettings = vi.fn();
  const listSkills = vi.fn();
  const installSkill = vi.fn();
  const uninstallSkill = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    window.localStorage.clear();
    updateSettings.mockImplementation(async (input) => ({ ...extensionsSettings(), ...input }));
    listSkills.mockResolvedValue({ items: extensionSkills, warnings: [] });
    installSkill.mockResolvedValue({ ok: true, name: "new-skill" });
    uninstallSkill.mockResolvedValue({ ok: true });
    setupBridge({
      "settings.get": vi.fn(async () => extensionsSettings()), "settings.update": updateSettings,
      "skills.list": listSkills, "skills.install": installSkill, "skills.uninstall": uninstallSkill,
      "browserBridge.getStatus": vi.fn(async () => extensionBrowserStatus),
      "plugins.list": vi.fn(async () => extensionPlugins({ "browser-tools": { loaded: true, enabled: true } })),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reveals the extension directory in Explorer on Windows", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const reveal = vi.fn(async () => ({ ok: true }));
    overrideBridge({
      "browserBridge.getStatus": async () => ({ ...extensionBrowserStatus, enabled: true, runState: "extension_offline" }),
      "browserBridge.revealExtensionDirectory": reveal,
    });
    render(<ExtensionsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "在文件资源管理器中显示" }));
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  it("shows Chrome connection without requiring a source path and navigates tabs with the keyboard", async () => {
    const user = userEvent.setup();
    render(<ExtensionsPage />);
    expect(await screen.findByRole("heading", { name: "会话插件" })).toBeVisible();
    expect(await screen.findByText("已连接，可以在对话中使用 Chrome")).toBeVisible();
    expect(screen.queryByText("源码路径")).not.toBeInTheDocument();
    await user.type(screen.getByRole("searchbox"), "missing");
    expect(screen.getByText("没有找到匹配的插件。")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "插件" }));
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(screen.getByRole("tab", { name: "MCP" })).toHaveFocus();
    expect(screen.getByRole("heading", { name: "MCP 暂未接入" })).toBeVisible();
    expect(screen.getByRole("searchbox")).toBeDisabled();
  });

  it("labels a Skill that a context package carries with its package name and offers no uninstall for it", async () => {
    const user = userEvent.setup();
    listSkills.mockResolvedValue({ items: [{ name: "review-pr", description: "先看改动范围，再逐个文件找问题。", scope: "user", source: "package:review-kit", location: "/fixture/bundles/review-kit/context/skills/review-pr/SKILL.md", directory: "/fixture/bundles/review-kit/context/skills/review-pr", status: "available", removable: false, enabledForAgent: true, shadowed: false }], warnings: [] });
    render(<ExtensionsPage />);
    await user.click(screen.getByRole("tab", { name: "Skills" }));
    expect(await screen.findByText("用户 · 插件包 review-kit")).toBeVisible();
    expect(screen.queryByRole("button", { name: /卸载|删除/ })).toBeNull();
  });

  it("filters Skills, persists disabled names, and preserves successful state across tabs", async () => {
    const user = userEvent.setup();
    const onSettingsChange = vi.fn();
    render(<ExtensionsPage onSettingsChange={onSettingsChange} />);
    await user.click(screen.getByRole("tab", { name: "Skills" }));
    const toggle = await screen.findByRole("switch", { name: "主 Agent 使用 writing" });
    await user.type(screen.getByRole("searchbox"), "润色");
    expect(screen.queryByText("code-review")).not.toBeInTheDocument();
    await user.click(toggle);
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ skills: { disabled: ["writing"] } }));
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(onSettingsChange).toHaveBeenCalled();
    await user.click(screen.getByRole("tab", { name: "插件" }));
    await user.click(screen.getByRole("tab", { name: "Skills" }));
    expect(screen.getByRole("searchbox")).toHaveValue("润色");
    expect(screen.getByRole("switch", { name: "主 Agent 使用 writing" })).toHaveAttribute("aria-checked", "false");
  });

  it("keeps the previous state when saving fails and permits retry", async () => {
    const user = userEvent.setup();
    updateSettings.mockRejectedValueOnce(new Error("write failed"));
    render(<ExtensionsPage />);
    await user.click(screen.getByRole("tab", { name: "Skills" }));
    const toggle = await screen.findByRole("switch", { name: "主 Agent 使用 writing" });
    await user.click(toggle);
    expect(await screen.findByText(/保存失败/)).toBeVisible();
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
  });

  it("uses the install result to distinguish errors from success even if a name includes 失败", async () => {
    const user = userEvent.setup();
    installSkill.mockResolvedValueOnce({ ok: false, error: "所选目录里没有有效的 SKILL.md。" })
      .mockResolvedValueOnce({ ok: true, name: "失败记录汇总" });
    render(<ExtensionsPage />);
    await user.click(screen.getByRole("tab", { name: "Skills" }));
    const install = await screen.findByRole("button", { name: "安装 Skill" });
    await user.click(install);
    const problem = await screen.findByText("所选目录里没有有效的 SKILL.md。");
    expect(problem).toHaveAttribute("role", "alert");
    expect(problem).toHaveClass("text-on-danger");
    await user.click(install);
    const success = await screen.findByText("已安装 Skill：失败记录汇总");
    expect(success).toHaveAttribute("role", "status");
    expect(success).toHaveClass("text-on-success");
    expect(screen.queryByText("所选目录里没有有效的 SKILL.md。")).not.toBeInTheDocument();
  });

  it("retains install, uninstall confirmation and catalog refresh", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<ExtensionsPage />);
    await user.click(screen.getByRole("tab", { name: "Skills" }));
    await user.click(await screen.findByRole("button", { name: "安装 Skill" }));
    expect(installSkill).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "卸载 Skill writing" }));
    expect(uninstallSkill).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    listSkills.mockResolvedValue({ items: [extensionSkills[1]], warnings: [] });
    await user.click(screen.getByRole("button", { name: "卸载 Skill writing" }));
    await waitFor(() => expect(uninstallSkill).toHaveBeenCalledWith({ directory: extensionSkills[0].directory }));
    expect(screen.queryByRole("switch", { name: "主 Agent 使用 writing" })).not.toBeInTheDocument();
  });
});
