import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TurnPromptEditor } from "../components/conversation/TurnPromptEditor";
import { ResponseAnnotationCommentPopover } from "../components/messages/ResponseAnnotationCommentPopover";
import { ResponseAnnotationContext } from "../components/messages/response-annotation-context";
import { SessionRow } from "../components/sidebar/SessionRow";
import { SidebarSearchBox } from "../components/sidebar/SidebarSectionHeader";
import { TooltipProvider } from "../components/ui/Tooltip";
import { usePanelLayout } from "../components/workbench/use-panel-layout";
import { createAnnotationContextValue, makeAnnotation } from "./fixtures/response-annotation-helpers";
import { TestWorkbenchProviders } from "./helpers/workbench";

describe.each([
  ["isComposing", { isComposing: true }],
  ["keyCode 229", { keyCode: 229 }],
] as const)("session keyboard events during IME composition (%s)", (_flag, composing) => {
  it.each(["Enter", "Escape"])("keeps the session title editable on %s until composition ends", (key) => {
    const onRename = vi.fn();
    const session = { id: "sample", title: "旧标题", updatedAt: "2026-12-15T00:00:00Z", agentRunCount: 0 };
    render(
      <TooltipProvider>
        <SessionRow session={session} status="idle" isActive onSelect={vi.fn()} onRename={onRename} />
      </TooltipProvider>,
    );
    const title = () => screen.getByRole("button", { name: "旧标题" });
    fireEvent.doubleClick(title());
    const input = screen.getByRole("textbox", { name: "重命名会话 旧标题" });
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "新 biao" } });
    expect(fireEvent.keyDown(input, { key, ...composing })).toBe(true);
    expect(input).toHaveFocus();
    expect(onRename).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input, { data: "标" });
    fireEvent.change(input, { target: { value: "新标题" } });
    fireEvent.keyDown(input, { key });
    if (key === "Enter") {
      expect(onRename).toHaveBeenCalledTimes(1);
      expect(onRename).toHaveBeenCalledWith("新标题");
    } else expect(onRename).not.toHaveBeenCalled();
    expect(title()).toHaveFocus();
  });

  it("leaves the session search open when dismissing IME candidates", () => {
    const onClose = vi.fn();
    render(<SidebarSearchBox query="标题" onQueryChange={vi.fn()} onClose={onClose} />);
    const input = screen.getByRole("textbox", { name: "搜索会话标题和片段" });
    fireEvent.keyDown(input, { key: "Escape", ...composing });
    expect(onClose).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it("keeps the edited prompt and its focus while navigating candidates", () => {
    const onCancel = vi.fn(), onSubmit = vi.fn();
    const initial = { text: "问题", attachments: [], fileReferences: [], responseAnnotations: [] };
    render(
      <TooltipProvider>
        <TestWorkbenchProviders>
          <TurnPromptEditor sessionId="sample" initial={initial} onCancel={onCancel} onSubmit={onSubmit} />
        </TestWorkbenchProviders>
      </TooltipProvider>,
    );
    const input = screen.getByRole("textbox", { name: "编辑提问内容" });
    fireEvent.keyDown(input, { key: "Enter", ...composing });
    fireEvent.keyDown(input, { key: "Escape", ...composing });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("does not discard a reply comment when closing IME candidates", () => {
    const draft = makeAnnotation({ comment: "原评论" });
    const value = createAnnotationContextValue({ drafts: [draft], editingAnnotationId: draft.annotationId });
    render(
      <TooltipProvider>
        <ResponseAnnotationContext.Provider value={value}>
          <ResponseAnnotationCommentPopover scrollContainerRef={{ current: null }} />
        </ResponseAnnotationContext.Provider>
      </TooltipProvider>,
    );
    const input = screen.getByPlaceholderText("添加评论（可选）…");
    fireEvent.change(input, { target: { value: "编辑中" } });
    fireEvent.keyDown(input, { key: "Escape", ...composing });
    expect(value.setEditingAnnotationId).not.toHaveBeenCalled();
    expect(input).toHaveValue("编辑中");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(value.setEditingAnnotationId).toHaveBeenCalledWith(null);
  });

  it("ignores a composing Escape that reaches the compact workbench", () => {
    const panel = { isOpen: false, openPanel: vi.fn(), closePanel: vi.fn() };
    const { result } = renderHook(() => usePanelLayout(panel));
    act(() => result.current.handleContainerWidthChange(480));
    act(() => result.current.toggleSidebarMode());
    fireEvent.keyDown(window, { key: "Escape", ...composing });
    expect(result.current.compactSidebarOpen).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(result.current.compactSidebarOpen).toBe(false);
  });
});
