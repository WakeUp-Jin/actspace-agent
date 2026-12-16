import { act, render, screen } from "@testing-library/react";
import { ClientSessionStore } from "@actspace/client/sessions";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Composer } from "../components/Composer";
import { TestConversationView, TestSidebar } from "./helpers/workbench";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { TooltipProvider } from "../components/ui/Tooltip";
import { SessionProjectionProvider } from "../session";
import { projectionFixture } from "./projection-fixture";
import { setupBridge } from "./helpers/bridge";
import { mockHarnessEvolution } from "../mock/harness-evolution-fixture";
import { selectSessionView, sameSessionView } from "../components/workbench/projection-view";

function renderSidebar(view: "chat" | "evolution" = "chat", onSelectView = vi.fn()) {
  render(<TestSidebar sessions={[]} workspaces={[]} activeSessionId={null} mode="expanded" view={view} onSelectView={onSelectView} />);
  return onSelectView;
}

describe("侧栏「Harness 自进化」入口", () => {
  it("在「扩展」下面，点它切到自进化页，当前页高亮", async () => {
    setupBridge(mockHarnessEvolution());
    const onSelectView = renderSidebar("evolution");
    const entry = await screen.findByRole("button", { name: /^Harness 自进化/ });
    const extensions = screen.getByRole("button", { name: "扩展" });
    expect(extensions.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(entry).toHaveAttribute("aria-current", "page");
    await userEvent.setup().click(entry);
    expect(onSelectView).toHaveBeenCalledWith("evolution");
  });

  it("待审核的数量显示在入口右边，推送变化后更新", async () => {
    let pending = 4;
    const base = mockHarnessEvolution();
    const handle = setupBridge({ ...base, "harnessEvolution.overview": async () => ({ state: "idle", pendingReviewCount: pending, processingCount: 0 }) });
    renderSidebar();
    expect(await screen.findByLabelText("4 个待审核")).toHaveTextContent("4");
    pending = 0;
    act(() => handle.emit("harnessEvolutionChanged", { kind: "edit" }));
    await vi.waitFor(() => expect(screen.queryByLabelText(/个待审核/)).toBeNull());
  });

  it("Host 没起来时入口还在，只是没有数字", async () => {
    setupBridge({ "harnessEvolution.overview": async () => { throw new Error("Harness 还没有启动"); } });
    renderSidebar();
    expect(await screen.findByRole("button", { name: "Harness 自进化" })).toBeInTheDocument();
    expect(screen.queryByLabelText(/个待审核/)).toBeNull();
  });
});

describe("Harness 工程师的运行记录是只读的", () => {
  it("输入框锁住并写明原因，发不出消息", async () => {
    const onSend = vi.fn();
    render(<Composer contextSnapshot={null} readOnlyReason="这是 Harness 工程师的运行记录" onSend={onSend} />);
    const input = screen.getByPlaceholderText("这是 Harness 工程师的运行记录");
    expect(input).toBeDisabled();
    await userEvent.setup().keyboard("{Enter}");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("只读时收起编辑菜单、模式和权限入口，切回普通会话恢复操作", async () => {
    const user = userEvent.setup();
    const composer = (readOnlyReason?: string) => (
      <Composer mode="plan" contextSnapshot={null} readOnlyReason={readOnlyReason} permissionControl={<button type="button">切换权限</button>} />
    );
    const { rerender } = render(composer());
    await user.click(screen.getByLabelText("添加 Agent、上下文或工具"));
    expect(screen.getByPlaceholderText("搜索 Skills、文件…")).toBeInTheDocument();
    rerender(composer("这是 Harness 工程师的运行记录"));
    expect(screen.queryByLabelText("输入框工具栏")).toBeNull();
    expect(screen.queryByText("切换权限")).toBeNull();
    expect(screen.queryByPlaceholderText("搜索 Skills、文件…")).toBeNull();
    expect(screen.getByLabelText("运行位置")).toBeInTheDocument();
    rerender(composer());
    expect(screen.getByLabelText("退出 Plan 模式")).toBeEnabled();
    expect(screen.getByText("切换权限")).toBeEnabled();
    expect(screen.queryByPlaceholderText("搜索 Skills、文件…")).toBeNull();
  });

  it("查看工程师会话时，已落盘的原始指令也不能编辑重发", async () => {
    setupBridge();
    const store = new ClientSessionStore();
    const base = projectionFixture("s");
    store.applyEnvelope({ ...base, snapshot: { ...base.snapshot, harnessEngineer: { runId: "h1" } } });
    render(
      <TooltipProvider><RightPanelProvider>
        <SessionProjectionProvider sessionId="s" store={store}>
          <TestConversationView sessionId="s" isSessionReady onResendTurn={vi.fn()} onForkSession={vi.fn()} messages={[
            { kind: "user", id: "v2-10", turnId: "t1", runId: "run-1", sourceSeq: 10, content: "定时指令", createdAt: "2026-06-02T00:00:00.000Z" },
            { kind: "assistant", id: "v2-20", turnId: "t1", content: "定时运行结果", createdAt: "2026-06-02T00:00:01.000Z" },
          ]} />
        </SessionProjectionProvider>
      </RightPanelProvider></TooltipProvider>,
    );
    expect(await screen.findByPlaceholderText("这是 Harness 工程师的运行记录")).toBeDisabled();
    const prompt = screen.getByText("定时指令");
    expect(prompt.closest(".turn-prompt-card")).not.toHaveAttribute("data-editable", "true");
    await userEvent.setup().click(prompt);
    expect(screen.queryByLabelText("编辑提问内容")).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "更多消息操作" }));
    expect(await screen.findByRole("menuitem", { name: "复制消息" })).toBeEnabled();
    expect(screen.queryByRole("menuitem", { name: "分叉会话" })).toBeNull();
  });

  it("普通会话的输入框不受影响", () => {
    render(<Composer contextSnapshot={null} />);
    expect(screen.getByPlaceholderText("继续追问…")).toBeEnabled();
  });

  it("会话头上有 Harness 工程师标记，投影视图就带上它", () => {
    const cell = (marker?: { runId: string }) => ({
      status: "ready", error: null, window: undefined, projectionValues: {}, projectionRevisions: {},
      snapshot: { messages: [], pendingInbox: [], activity: {}, harnessEngineer: marker },
    }) as never;
    expect(selectSessionView(cell({ runId: "r1" }))?.harnessEngineer).toBe(true);
    expect(selectSessionView(cell())?.harnessEngineer).toBeUndefined();
    expect(sameSessionView(selectSessionView(cell({ runId: "r1" })), selectSessionView(cell()))).toBe(false);
  });
});
