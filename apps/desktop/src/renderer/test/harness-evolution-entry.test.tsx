import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Composer } from "../components/Composer";
import { TestSidebar } from "./helpers/workbench";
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
