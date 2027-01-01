import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestWorkbenchLayout } from "./helpers/workbench";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";

import { SessionProjectionProvider } from "../session";
import { mockContextSnapshot } from "./fixtures/workbenchFixture";
import { setupBridge } from "./helpers/bridge";

const originalInnerWidth = window.innerWidth;

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
}

type WorkbenchProps = Parameters<typeof TestWorkbenchLayout>[0];

const responsiveSessions: WorkbenchProps["sessions"] = [
  {
    id: "session-responsive",
    title: "Responsive layout",
    updatedAt: new Date().toISOString(),
    agentRunCount: 0,
    workspaceRoot: "/tmp/workspace",
  },
];

function WorkbenchFixture(overrides: Partial<WorkbenchProps> = {}) {
  return (
    <StrictMode>
      <RightPanelProvider>
        <TestWorkbenchLayout
          sessions={responsiveSessions}
          activeSessionId="session-responsive"
          title="Responsive layout"
          messages={[]}
          contextSnapshot={null}
          selectedWorkspaceRoot="/tmp/workspace"
          {...overrides}
        />
      </RightPanelProvider>
    </StrictMode>
  );
}

function renderWorkbench(overrides: Partial<WorkbenchProps> = {}) {
  return render(<WorkbenchFixture {...overrides} />);
}

// SettingsPage 是 React.lazy：本文件第一次打开设置要等 vite 转译整棵设置树，CI 冷缓存下超过 findBy 默认的 1 s。
function findSettingsBackButton() {
  return screen.findByRole("button", { name: "返回应用" }, { timeout: 10_000 });
}

// TrajectoryView 也是 React.lazy，第一次切到轨迹视图同样要等冷转译。
function findTrajectoryView() {
  return screen.findByTestId("trajectory-view", {}, { timeout: 10_000 });
}

function StatefulWorkbench({ sessions }: { sessions: WorkbenchProps["sessions"] }) {
  const [activeSessionId, setActiveSessionId] = useState(sessions[0]?.id ?? null);
  const activeTitle = sessions.find((session) => session.id === activeSessionId)?.title ?? "New chat";
  return (
    <WorkbenchFixture
      sessions={sessions}
      activeSessionId={activeSessionId}
      title={activeTitle}
      onSelectSession={setActiveSessionId}
    />
  );
}

describe("WorkbenchLayout narrow window behavior", () => {
  beforeEach(() => {
    window.localStorage.clear();
    setViewportWidth(480);
  });

  afterEach(() => {
    window.localStorage.clear();
    setViewportWidth(originalInnerWidth);
  });

  it("reads chrome, footer and popup from the contextEstimate projection", async () => {
    const contextSnapshot = { ...mockContextSnapshot, totalTokens: 1_000, maxTokens: 1_000_000, percentUsed: 0.1, cumulativeTokens: 549000 };
    const getSessionProjectionSnapshot = vi.fn(async () => ({
      kind: "session-projection", schemaVersion: 1, sessionId: "session-responsive", throughJournalSeq: 3,
      activeMessageIds: [], deferredToolCalls: [], window: { events: [], fromSeq: 0, throughJournalSeq: 3, beforeSeq: null, turnOffset: 0, requestOffset: 0 },
      snapshot: {
        kind: "session-snapshot", schemaVersion: 1, sessionId: "session-responsive",
        createdAt: "2026-09-15T00:00:00Z", updatedAt: "2026-09-15T00:00:03Z",
        workspaceRoot: null, throughJournalSeq: 3, accessState: "read-write",
        metadata: { title: null, pinned: false, archived: false },
        messages: [], tools: [], pendingInbox: [], todos: [], delegations: [], lineage: null,
        usage: { inputTokens: 549_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 549_000, costUsd: null },
        activity: { turnCount: 1, completedTurnCount: 1, stepCount: 1, activeTurnId: null, activeStepId: null, compactionCount: 0, activeCompactionId: null, lastCompactionSummary: null, timing: { llmMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 } },
      },
      values: {
        contextEstimate: {
          schemaVersion: 1, estimatorVersion: "chars4-block4-message4", totalEstimatedTokens: 49_000,
          buckets: { systemPrompt: 9_000, tools: 0, rules: 0, skills: 0, summarizedConversation: 0, conversation: 40_000 },
          contextWindow: 1_000_000, model: null, percentUsed: 4.9, entries: [], summaries: [], requestId: "request-1", throughJournalSeq: 3, updatedAt: "2026-09-15T00:00:03Z",
        },
      },
    }));
    setupBridge({ "sessions.getProjectionSnapshot": getSessionProjectionSnapshot, "events.sessionLive": () => () => undefined });
    const user = userEvent.setup();
    render(
      <SessionProjectionProvider sessionId="session-responsive">
        <WorkbenchFixture isSessionReady messages={[{ kind: "user", id: "user-1", content: "hello", createdAt: "2026-09-15T00:00:00Z" }]} contextSnapshot={contextSnapshot} getSessionPreview={() => ({ sessionId: "session-responsive", contextSnapshot })} />
      </SessionProjectionProvider>,
    );
    await waitFor(() => expect(getSessionProjectionSnapshot).toHaveBeenCalled());
    await user.click(screen.getByRole("button", { name: "上下文用量 5%" }));
    expect(screen.getByText("5% 已用")).toBeVisible();
    expect(screen.getByText("≈49K / 1M Token")).toBeVisible();
    await user.hover(screen.getByRole("button", { name: "查看会话详情： Responsive layout" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("累计 Token：549K");
    expect(screen.getByRole("tooltip")).not.toHaveTextContent("上下文");
  });

  it("keeps the main conversation full-width and opens the session sidebar as an overlay", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    expect(screen.queryByTestId("compact-sidebar-overlay")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "展开会话侧栏" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Choose workspace app" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看工作区环境" })).toBeInTheDocument();
    expect(screen.getByLabelText("消息输入框")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "展开会话侧栏" }));

    const overlay = screen.getByTestId("compact-sidebar-overlay");
    expect(overlay).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收起会话侧栏" })).toBeInTheDocument();
    expect(within(overlay).getByText("Responsive layout")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "关闭会话侧栏浮层" }));
    expect(screen.queryByTestId("compact-sidebar-overlay")).not.toBeInTheDocument();
  });

  it("starts a session with Ctrl+N even when the compact sidebar is closed", async () => {
    const onNewSession = vi.fn();
    renderWorkbench({ onNewSession });
    const input = screen.getByLabelText("消息输入框");
    for (const extra of [{ shiftKey: true }, { altKey: true }, { repeat: true }, { isComposing: true }, { keyCode: 229 }]) {
      fireEvent.keyDown(input, { key: "n", ctrlKey: true, ...extra });
    }
    expect(onNewSession).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(input, { key: "n", ctrlKey: true })).toBe(false);
    expect(onNewSession).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(input).toHaveFocus());
  });

  it("lets approval content shrink with the 480px conversation column", async () => {
    const user = userEvent.setup();
    const { container } = renderWorkbench({
      messages: [
        {
          kind: "user",
          id: "user-responsive-approval",
          content: "Check a command that has a long approval explanation at the narrow window width.",
          createdAt: "2026-08-05T10:00:00.000Z",
        },
        {
          kind: "bash",
          id: "bash-responsive-approval",
          status: "pending",
          title: "Run Bash command: wc",
          command: 'wc -l "Demos/finding-your-unknowns-box.html"',
          reason: "Bash always-ask mode is enabled (ACTSPACE_BASH_ALWAYS_ASK=1)",
          policyLabel: "Allowlist",
          approvalRequestId: "approval-responsive",
          createdAt: "2026-08-05T10:00:01.000Z",
        },
      ],
    });

    expect(container.querySelector(".conversation-shell")).toHaveClass(
      "min-w-0",
      "grid-cols-[minmax(0,1fr)]",
    );
    expect(container.querySelector(".conversation-message-viewport")).toHaveClass("min-w-0");
    expect(container.querySelector(".message-stack")).toHaveClass("min-w-0");
    expect(container.querySelector(".message-turn")).toHaveClass("min-w-0");
    expect(container.querySelector(".turn-body")).toHaveClass("min-w-0");
    expect(container.querySelector(".composer-zone")).toHaveClass("min-w-0");

    await user.click(screen.getByRole("button", { name: /^过程/ }));
    expect(screen.getByRole("button", { name: "运行" })).toBeInTheDocument();
  });

  it("opens the right panel as an overlay and closes it with Escape", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await user.click(screen.getByRole("button", { name: "打开面板" }));

    expect(screen.getByTestId("compact-right-panel-overlay")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "可添加的面板" })).toBeInTheDocument();
    expect(screen.getByLabelText("消息输入框")).toBeInTheDocument();

    const addPanel = screen.getByRole("button", { name: "添加面板" });
    await user.click(addPanel);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(addPanel).toHaveFocus());
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(screen.getByTestId("compact-right-panel-overlay")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("compact-right-panel-overlay")).not.toBeInTheDocument();
  });

  it("dismisses the tab list before dismissing the right overlay on Escape", async () => {
    const user = userEvent.setup();
    render(
      <RightPanelProvider initialOpen initialTabs={[
        { id: "one", kind: "image", title: "one.png", src: "data:image/png;base64,AA==" },
        { id: "two", kind: "image", title: "two.png", src: "data:image/png;base64,AA==" },
      ]}>
        <TestWorkbenchLayout sessions={responsiveSessions} activeSessionId="session-responsive" title="Responsive layout" messages={[]} contextSnapshot={null} />
      </RightPanelProvider>,
    );
    const second = screen.getByRole("tab", { name: "two.png" });
    const scroller = second.closest("[data-tab-id]")!.parentElement!;
    Object.defineProperties(scroller, { clientWidth: { value: 100 }, scrollWidth: { value: 200 } });
    await user.click(second);
    const trigger = screen.getByRole("button", { name: "所有标签页" });
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("compact-right-panel-overlay")).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("compact-right-panel-overlay")).not.toBeInTheDocument();
  });

  it("closes only an open popover on Escape, leaving the overlay right panel open", async () => {
    const user = userEvent.setup();
    renderWorkbench({
      contextSnapshot: mockContextSnapshot,
      messages: [{ kind: "user", id: "message-1", renderKey: "message-1", content: "你好", createdAt: "2026-10-06T00:00:00.000Z" }],
    });
    await user.click(screen.getByRole("button", { name: "打开面板" }));
    const usage = screen.getAllByRole("button", { name: /^上下文用量 / })[0];

    await user.click(usage);
    expect(screen.getByRole("dialog", { name: "上下文用量" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "上下文用量" })).not.toBeInTheDocument();
    expect(screen.getByTestId("compact-right-panel-overlay")).toBeInTheDocument();

    // 焦点不在浮层里（例如选区菜单）时，Esc 由 Radix 在 document 上处理，窗口上的 Esc 处理要跳过它。
    await user.click(usage);
    act(() => (document.activeElement as HTMLElement).blur());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "上下文用量" })).not.toBeInTheDocument();
    expect(screen.getByTestId("compact-right-panel-overlay")).toBeInTheDocument();

    // 圆环的 Tooltip 也是 Radix 浮层，会先吃掉一次 Esc；失焦并移开指针后，Esc 才轮到右侧面板。
    await user.unhover(usage);
    act(() => usage.blur());
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("compact-right-panel-overlay")).not.toBeInTheDocument();
  });

  it("keeps the regular SplitView panes at desktop widths", async () => {
    const user = userEvent.setup();
    setViewportWidth(1120);
    const { container } = renderWorkbench();

    expect(screen.getByRole("button", { name: "收起会话侧栏" })).toBeInTheDocument();
    expect(container.querySelector("aside.sidebar")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "打开面板" }));

    expect(screen.queryByTestId("compact-right-panel-overlay")).not.toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "可添加的面板" })).toBeInTheDocument();
    expect(screen.getByRole("separator", { name: "调整预览面板宽度" })).toBeInTheDocument();
  });

  it("hides the previous right panel on quick open before the split view reports the new width", async () => {
    const user = userEvent.setup();
    setViewportWidth(1440);
    const view = renderWorkbench({ composerFocusRequestId: 0 });
    await user.type(screen.getByLabelText("消息输入框"), "留在这里");
    await user.click(screen.getByRole("button", { name: "打开面板" }));
    expect(screen.getByRole("button", { name: "关闭面板" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "设置" }));
    await findSettingsBackButton();

    // Settings unmounts the split view. Its last reported width still belongs to the wide window.
    setViewportWidth(640);
    view.rerender(<WorkbenchFixture composerFocusRequestId={1} />);
    await waitFor(() => expect(screen.getByLabelText("消息输入框")).toHaveFocus());
    expect(screen.getByLabelText("消息输入框")).toHaveValue("留在这里");
    expect(screen.getByRole("button", { name: "打开面板" })).toBeInTheDocument();
    expect(screen.queryByTestId("compact-right-panel-overlay")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "打开面板" }));
    expect(screen.getByRole("button", { name: "关闭面板" })).toBeInTheDocument();
  }, 15_000);

  it("restores an unsent draft after visiting Settings", async () => {
    const user = userEvent.setup();
    setViewportWidth(1120);
    renderWorkbench();

    await user.type(screen.getByLabelText("消息输入框"), "keep this draft");
    await user.click(screen.getByRole("button", { name: "设置" }));
    await user.click(await findSettingsBackButton());

    expect(screen.getByLabelText("消息输入框")).toHaveValue("keep this draft");
  });

  it("opens extensions beside the sidebar and restores the chat draft", async () => {
    const user = userEvent.setup();
    setViewportWidth(1440);
    renderWorkbench();
    await user.type(screen.getByLabelText("消息输入框"), "extension draft");
    await user.click(screen.getByRole("button", { name: "打开面板" }));
    await user.click(screen.getByRole("button", { name: "扩展" }));
    expect(await screen.findByRole("main", { name: "扩展内容" })).toBeVisible();
    expect(screen.getByRole("main", { name: "扩展内容" }).parentElement).toHaveClass("pt-[var(--window-chrome-strip-height)]");
    expect(screen.getByRole("navigation", { name: "会话" })).toBeVisible();
    expect(screen.queryByRole("separator", { name: "调整预览面板宽度" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "打开面板" })).not.toBeInTheDocument();
    await user.click(within(screen.getByRole("navigation", { name: "会话" })).getByText("Responsive layout"));
    expect(screen.getByLabelText("消息输入框")).toHaveValue("extension draft");
    expect(screen.getByRole("separator", { name: "调整预览面板宽度" })).toBeVisible();
  });

  it("closes the compact sidebar when selecting extensions", async () => {
    const user = userEvent.setup();
    renderWorkbench();
    await user.click(screen.getByRole("button", { name: "展开会话侧栏" }));
    await user.click(screen.getByRole("button", { name: "扩展" }));
    expect(screen.queryByTestId("compact-sidebar-overlay")).not.toBeInTheDocument();
    expect(await screen.findByRole("main", { name: "扩展内容" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "展开会话侧栏" }));
    await user.click(screen.getByRole("button", { name: "新建会话" }));
    expect(screen.getByLabelText("消息输入框")).toBeVisible();
  });

  it("keeps separate unsent drafts for different sessions", async () => {
    const user = userEvent.setup();
    setViewportWidth(1120);
    const sessions: WorkbenchProps["sessions"] = [
      {
        id: "session-a",
        title: "Session A",
        updatedAt: "2026-08-05T10:00:00.000Z",
        agentRunCount: 0,
        workspaceRoot: "/tmp/workspace",
      },
      {
        id: "session-b",
        title: "Session B",
        updatedAt: "2026-08-05T09:00:00.000Z",
        agentRunCount: 0,
        workspaceRoot: "/tmp/workspace",
      },
    ];
    const { rerender } = renderWorkbench({ sessions, activeSessionId: "session-a", title: "Session A" });

    await user.type(screen.getByLabelText("消息输入框"), "draft for A");
    rerender(<WorkbenchFixture sessions={sessions} activeSessionId="session-b" title="Session B" />);
    await waitFor(() => expect(screen.getByLabelText("消息输入框")).toHaveValue(""));

    await user.type(screen.getByLabelText("消息输入框"), "draft for B");
    rerender(<WorkbenchFixture sessions={sessions} activeSessionId="session-a" title="Session A" />);
    await waitFor(() => expect(screen.getByLabelText("消息输入框")).toHaveValue("draft for A"));

    rerender(<WorkbenchFixture sessions={sessions} activeSessionId="session-b" title="Session B" />);
    await waitFor(() => expect(screen.getByLabelText("消息输入框")).toHaveValue("draft for B"));
  });

  it("navigates the visited session history with the chrome back and forward buttons", async () => {
    const user = userEvent.setup();
    setViewportWidth(1120);
    const sessions: WorkbenchProps["sessions"] = [
      {
        id: "session-a",
        title: "Session A",
        updatedAt: "2026-08-05T10:00:00.000Z",
        agentRunCount: 0,
        workspaceRoot: "/tmp/workspace",
      },
      {
        id: "session-b",
        title: "Session B",
        updatedAt: "2026-08-05T09:00:00.000Z",
        agentRunCount: 0,
        workspaceRoot: "/tmp/workspace",
      },
    ];
    render(<StatefulWorkbench sessions={sessions} />);

    await user.click(screen.getByRole("button", { name: "B" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Session B" })).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "后退" })).not.toBeDisabled();

    await user.click(screen.getByRole("button", { name: "后退" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Session A" })).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "前进" })).not.toBeDisabled();
  });

  it("recalls persisted user messages through the Workbench composer", async () => {
    const user = userEvent.setup();
    setViewportWidth(1120);
    renderWorkbench({
      messages: [
        {
          kind: "user",
          id: "user-history-1",
          content: "previous session prompt",
          createdAt: "2026-08-05T10:00:00.000Z",
        },
        {
          kind: "assistant",
          id: "assistant-history-1",
          content: "Previous reply",
          createdAt: "2026-08-05T10:00:01.000Z",
        },
      ],
    });

    const input = screen.getByLabelText("消息输入框");
    await user.click(input);
    await user.keyboard("{ArrowUp}");

    expect(input).toHaveValue("previous session prompt");
  });

  it("switches the stable session shell between Chat and Trajectory without losing the composer draft", async () => {
    const user = userEvent.setup();
    setViewportWidth(1120);
    renderWorkbench({
      messages: [
        {
          kind: "user",
          id: "user-trajectory-toggle",
          content: "show the trajectory",
          createdAt: "2026-08-05T10:00:00.000Z",
        },
        {
          kind: "assistant",
          id: "assistant-trajectory-toggle",
          content: "Here is the conversation.",
          createdAt: "2026-08-05T10:00:01.000Z",
        },
      ],
    });

    const input = screen.getByLabelText("消息输入框");
    await user.type(input, "keep this while inspecting the run");
    await user.click(screen.getByRole("button", { name: "查看执行轨迹" }));

    expect(await findTrajectoryView()).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "会话消息" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("消息输入框")).toHaveValue("keep this while inspecting the run");

    await user.click(screen.getByRole("button", { name: "返回对话" }));
    expect(screen.getByRole("region", { name: "会话消息" })).toBeInTheDocument();
    expect(screen.getByLabelText("消息输入框")).toHaveValue("keep this while inspecting the run");
  });

  it("keeps the blank-session draft available in the bottom trajectory composer", async () => {
    const user = userEvent.setup();
    renderWorkbench();
    await user.type(screen.getByLabelText("消息输入框"), "draft before inspecting");
    await user.click(screen.getByRole("button", { name: "查看执行轨迹" }));
    expect(screen.getAllByLabelText("消息输入框")).toHaveLength(1);
    expect(screen.getByLabelText("消息输入框")).toHaveValue("draft before inspecting");
    await user.click(screen.getByRole("button", { name: "返回对话" }));
    expect(screen.getByLabelText("消息输入框")).toHaveValue("draft before inspecting");
  });

  it("remembers the selected main view per session", async () => {
    const user = userEvent.setup();
    setViewportWidth(1120);
    const sessions: WorkbenchProps["sessions"] = [
      { id: "session-view-a", title: "Session View A", updatedAt: "2026-08-05T10:00:00.000Z", agentRunCount: 1, workspaceRoot: "/tmp/workspace" },
      { id: "session-view-b", title: "Session View B", updatedAt: "2026-08-05T09:00:00.000Z", agentRunCount: 1, workspaceRoot: "/tmp/workspace" },
    ];
    const { rerender } = renderWorkbench({
      sessions,
      activeSessionId: "session-view-a",
      title: "Session View A",
      messages: [{ kind: "assistant", id: "assistant-view-a", content: "A", createdAt: "2026-08-05T10:00:01.000Z" }],
    });

    await user.click(screen.getByRole("button", { name: "查看执行轨迹" }));
    expect(await findTrajectoryView()).toBeInTheDocument();

    rerender(<WorkbenchFixture sessions={sessions} activeSessionId="session-view-b" title="Session View B" messages={[{ kind: "assistant", id: "assistant-view-b", content: "B", createdAt: "2026-08-05T09:00:01.000Z" }]} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "查看执行轨迹" })).toBeInTheDocument());

    rerender(<WorkbenchFixture sessions={sessions} activeSessionId="session-view-a" title="Session View A" messages={[{ kind: "assistant", id: "assistant-view-a", content: "A", createdAt: "2026-08-05T10:00:01.000Z" }]} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "返回对话" })).toBeInTheDocument());
    expect(await findTrajectoryView()).toBeInTheDocument();
  });

  it("lets the right panel use the wide-screen space left after protecting the conversation", async () => {
    const user = userEvent.setup();
    setViewportWidth(2048);
    renderWorkbench();

    await user.click(screen.getByRole("button", { name: "打开面板" }));

    expect(screen.getByRole("separator", { name: "调整预览面板宽度" })).toHaveAttribute("aria-valuemax", "1228");

    await user.click(screen.getByRole("button", { name: "收起会话侧栏" }));
    expect(screen.getByRole("separator", { name: "调整预览面板宽度" })).toHaveAttribute("aria-valuemax", "1488");
  });

  it("resizes the right panel from the keyboard and restores its default width on double click", async () => {
    const user = userEvent.setup();
    setViewportWidth(2048);
    renderWorkbench();

    await user.click(screen.getByRole("button", { name: "打开面板" }));
    const separator = screen.getByRole("separator", { name: "调整预览面板宽度" });
    separator.focus();
    await user.keyboard("{End}");
    expect(separator).toHaveAttribute("aria-valuenow", "1228");

    await user.dblClick(separator);
    expect(separator).toHaveAttribute("aria-valuenow", "390");
  });

  it("returns from Settings to chat without an analysis entry", async () => {
    const user = userEvent.setup();
    setViewportWidth(1120);
    renderWorkbench();

    await user.click(screen.getByRole("button", { name: "设置" }));
    expect(screen.getByRole("navigation", { name: "设置导航" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "分析观测" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "使用统计" })).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "设置导航" })).getByRole("button", { name: "归档" })).toBeInTheDocument();
    await user.click(await findSettingsBackButton());
    expect(screen.getByLabelText("消息输入框")).toBeInTheDocument();
  });
});
