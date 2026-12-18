import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GeneralSection } from "../components/settings/sections/GeneralSection";
import { AgentFormDialog } from "../components/space/roster/AgentFormDialog";
import { KeepAgentDialog } from "../components/space/roster/KeepAgentDialog";
import { TooltipProvider } from "../components/ui/Tooltip";
import { extensionsSettings } from "./fixtures/extensionsFixture";
import { setupBridge } from "./helpers/bridge";

describe.each([
  ["isComposing", { isComposing: true }],
  ["keyCode 229", { keyCode: 229 }],
] as const)("name editing during IME composition (%s)", (_flag, composing) => {
  it.each(["create", "promote"])("does not dismiss or submit the %s agent dialog", async (action) => {
    const save = vi.fn(() => new Promise(() => {}));
    const onClose = vi.fn();
    setupBridge({ "agents.create": save, "agents.promote": save });
    render(
      <TooltipProvider>
        {action === "create" ? (
          <AgentFormDialog onSaved={vi.fn()} notify={vi.fn()} onClose={onClose} />
        ) : (
          <KeepAgentDialog agent={{ id: "sample", name: "助手", avatar: 1 }} onClose={onClose} />
        )}
      </TooltipProvider>,
    );
    const name = await screen.findByRole("textbox", { name: /名字/ });
    fireEvent.change(name, { target: { value: "助手 zhong" } });
    fireEvent.keyDown(name, { key: "Escape", ...composing });
    fireEvent.keyDown(name, { key: "Enter", ...composing });
    expect(save).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: "助手中文" } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect(save).toHaveBeenCalledOnce();
  });

  it("saves only the finished display name", () => {
    const save = vi.fn(() => new Promise<null>(() => {}));
    const { db } = setupBridge();
    render(
      <TooltipProvider>
        <GeneralSection
          settings={extensionsSettings()} settingsV4={db.settingsV4} onUpdateNamespace={save}
          onUpdate={vi.fn()} onConnectProvider={vi.fn()} onClearProvider={vi.fn()} onSaveProviderKey={vi.fn()}
          onNavigate={vi.fn()} onRefresh={vi.fn()} onReplaceSettings={vi.fn()}
        />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "编辑显示名称" }));
    const name = screen.getByRole("textbox", { name: "显示名称" });
    fireEvent.change(name, { target: { value: "小 ming" } });
    fireEvent.keyDown(name, { key: "Enter", ...composing });
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: "小明" } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      patch: { personalization: expect.objectContaining({ displayName: "小明" }) },
    }));
  });
});
