import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { MessageBlock, SubagentListItem } from "@actspace/shared";
import { SubagentsPanel } from "../components/right-panel/SubagentsPanel";
import { TooltipProvider } from "../components/ui/Tooltip";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { capabilitiesOf, type RunTarget } from "../target/run-target";
import { RunTargetContext } from "../target/run-target-context";
import { overrideBridge } from "./helpers/bridge";

// 子轨迹本身由 TrajectoryView 渲染（另有测试），这里只看面板把哪个会话、从哪个 seq 之后交给它。
vi.mock("../components/TrajectoryView", () => ({
  TrajectoryView: ({ sessionId, variant, afterSeq }: { sessionId?: string; variant?: string; afterSeq?: number }) =>
    <div data-testid="child-trajectory" data-session={sessionId} data-variant={variant} data-after={afterSeq ?? ""} />,
}));

// 测试直接把消息块当作 transcript 事件传入，跳过事件到消息块的投影。
vi.mock("@actspace/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@actspace/shared")>()),
  createMessageBlocks: (events: unknown[]) => events as MessageBlock[],
}));

const item = (agentId: string, status: SubagentListItem["status"], extra: Partial<SubagentListItem> = {}): SubagentListItem => ({
  agentId, ordinal: 1, kind: "local", preset: "general", description: agentId, status, activationCount: 1, background: false,
  createdAt: "2026-11-04T09:05:00.000Z", activeSince: "2026-11-04T09:05:00.000Z", transcriptPath: `/data/sessions/${agentId}.jsonl`, ...extra,
});
const panel = (focus?: Parameters<typeof SubagentsPanel>[0]["focus"]) => render(<TooltipProvider><RightPanelProvider initialOpen><SubagentsPanel sessionId="parent" focus={focus} /></RightPanelProvider></TooltipProvider>);
// 行按钮的可读名称以描述开头；运行中的行旁边还有「停止 <描述>」按钮。
const row = (description: string) => screen.getByRole("button", { name: new RegExp(`^${description}`) });

it("groups running and other agents as cards, shows status text, tokens and duration, and stops a running one from its row", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2026-11-04T09:06:12.000Z") });
  const interrupt = vi.fn().mockResolvedValue({ ok: true });
  overrideBridge({
    "sessions.getSubagents": vi.fn().mockResolvedValue([
      item("scan", "running", { model: "deepseek/deepseek-v4", activationCount: 3, totalTokens: 12_630 }),
      item("review", "ended", { kind: "fork", preset: undefined, activationCount: 2, result: "提交顺序没问题\n细节见下", endedAt: "2026-11-04T09:05:09.000Z" }),
      item("port", "ended", { kind: "codex", preset: undefined, result: "Looks fine" }),
      item("broken", "failed"),
      item("old", "interrupted", { legacy: true, preset: "explore" }),
    ]),
    "sessions.getSubAgentTranscript": vi.fn().mockResolvedValue([]),
    "sessions.interruptSubagent": interrupt,
  });
  try {
    panel();
    expect(await screen.findByRole("group", { name: "运行中 · 1" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "其他 · 4" })).toBeInTheDocument();
    // 运行中：第二行是此刻在做什么（没有动态时「正在思考」），右上 token，右下「运行中 · 耗时」；列表不显示种类、模型和第 N 轮。
    expect(row("scan")).toHaveTextContent(/正在思考.*12\.6K tokens.*运行中 · 1m 12s/);
    expect(row("scan")).not.toHaveTextContent(/通用|deepseek|第 \d+ 轮/);
    // 结束的：最终回复第一行，右下只有状态文字和最近一次激活的耗时（没有图标、没有第 N 轮）；没有 token 时不显示。
    expect(row("review")).toHaveTextContent(/提交顺序没问题.*已结束 · 9s/);
    expect(row("review")).not.toHaveTextContent(/tokens|Fork|第 \d+ 轮/);
    expect(row("review").querySelectorAll("svg")).toHaveLength(0);
    expect(row("port")).toHaveTextContent(/Looks fine.*已结束/);
    expect(row("broken").querySelector(".text-on-danger")).toHaveTextContent("失败");
    // 没有最终回复时左侧不再重复写状态，状态只在右侧出现一次。
    expect(row("old").textContent?.match(/已中断/g)).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^停止 / })).toHaveLength(1);
    // 停止不常驻：平时是转圈，悬停或聚焦这一行才显示停止按钮（键盘也能按到）。
    const stop = screen.getByRole("button", { name: "停止 scan" });
    expect(stop.className).toMatch(/(^| )opacity-0( |$)/);
    expect(stop.className).toContain("group-hover/row:opacity-100");
    expect(stop.className).toContain("focus-visible:opacity-100");
    expect(stop.parentElement?.querySelector(".animate-spin")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "停止 scan" }));
    await waitFor(() => expect(interrupt).toHaveBeenCalledWith({ sessionId: "parent", agentId: "scan" }));
  } finally { vi.useRealTimers(); }
});

it("puts model and status text in a one-line detail header, the kind in its hover text, and the view toggle last", async () => {
  overrideBridge({
    "sessions.getSubagents": vi.fn().mockResolvedValue([item("scan", "ended", { preset: "explore", model: "claude-sonnet-5-5", activationCount: 2, endedAt: "2026-11-04T09:06:12.000Z" })]),
    "sessions.getSubAgentTranscript": vi.fn().mockResolvedValue([]),
  });
  panel({ agentId: "scan", view: "chat", revision: 1 });
  const header = (await screen.findByRole("heading", { name: "scan" })).closest("header")!;
  expect(header).toHaveTextContent(/sonnet.*已结束 · 1m 12s/i);
  expect(header).not.toHaveTextContent(/第 \d+ 轮/);
  expect(header.querySelectorAll("svg")).toHaveLength(2);
  expect(header).not.toHaveTextContent("探索");
  expect(header.querySelector('[title="scan · 探索"]')).not.toBeNull();
  expect(header).not.toHaveTextContent("子 Agent /");
  expect(header.lastElementChild).toHaveAccessibleName("查看执行轨迹");
});

it("reports a failed stop on the list", async () => {
  overrideBridge({
    "sessions.getSubagents": vi.fn().mockResolvedValue([item("scan", "running")]),
    "sessions.interruptSubagent": vi.fn().mockResolvedValue({ ok: false, message: "子智能体已经结束" }),
  });
  panel();
  fireEvent.click(await screen.findByRole("button", { name: "停止 scan" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("停止失败：子智能体已经结束");
});

it("navigates within the panel while rejecting stale transcript responses", async () => {
  let finishOld!: (value: never[]) => void;
  const transcript = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; })).mockResolvedValue([]);
  overrideBridge({ "sessions.getSubagents": vi.fn().mockResolvedValue([item("first", "ended"), item("second", "ended")]), "sessions.getSubAgentTranscript": transcript });
  const { unmount } = panel();
  await screen.findByRole("group", { name: "其他 · 2" });
  fireEvent.click(row("first"));
  await waitFor(() => expect(transcript).toHaveBeenCalledTimes(1));
  // 记录按子智能体 id 和记录文件路径取。
  expect(transcript.mock.calls[0][0]).toEqual({ transcriptRef: { kind: "subagent_transcript", sessionId: "parent", agentRunId: "", runId: "first", path: "/data/sessions/first.jsonl" } });
  fireEvent.click(screen.getByRole("button", { name: "返回子 Agent 列表" }));
  fireEvent.click(row("second"));
  await waitFor(() => expect(transcript).toHaveBeenCalledTimes(2));
  await act(async () => finishOld([]));
  expect(screen.getByRole("heading", { name: "second" })).toBeInTheDocument();
  unmount();
});

it("renders the transcript with the main conversation's turn layout and drops empty reply text", async () => {
  const blocks: MessageBlock[] = [
    { kind: "user", id: "u1", content: "Read the docs.", createdAt: "now" },
    { kind: "thinking", id: "t1", title: "Thinking", content: "plan", status: "completed", createdAt: "now" },
    { kind: "assistant", id: "a1", content: "  ", createdAt: "now" },
    { kind: "assistant", id: "a2", content: "Done reading.", createdAt: "now" },
  ] as MessageBlock[];
  overrideBridge({
    "sessions.getSubagents": vi.fn().mockResolvedValue([item("first", "ended")]),
    "sessions.getSubAgentTranscript": vi.fn().mockResolvedValue(blocks),
  });
  panel();
  fireEvent.click(await screen.findByRole("button", { name: /^first/ }));
  await screen.findByText("Done reading.");
  // 委派的任务是提问卡片，和主会话一样。
  expect(screen.getByLabelText("子 Agent 执行内容").querySelector(".turn-prompt-card")).toHaveTextContent("Read the docs.");
  const flow = screen.getByLabelText("子 Agent 执行内容").querySelector(".turn-body")!;
  // 空白回复不占位：只剩一段正文（只有思考、没有工具的轮次按主会话规则不收进 Worked for）。
  expect(Array.from(flow.querySelectorAll("[data-flow-kind='prose']"))).toHaveLength(1);
  // 子会话的回复操作里没有「分叉会话」。
  expect(screen.queryByText("分叉会话")).toBeNull();
});

it("folds a finished agent's tool work into Worked for, like the main conversation", async () => {
  const blocks = [
    { kind: "user", id: "u1", content: "Find usages.", createdAt: "2026-11-08T00:00:00.000Z" },
    { kind: "tool", id: "tool-1", toolCallId: "c1", toolName: "grep", title: "Grep", status: "completed", createdAt: "2026-11-08T00:00:01.000Z" },
    { kind: "assistant", id: "a1", content: "Found three.", createdAt: "2026-11-08T00:00:05.000Z" },
  ] as unknown as MessageBlock[];
  overrideBridge({
    "sessions.getSubagents": vi.fn().mockResolvedValue([item("first", "ended")]),
    "sessions.getSubAgentTranscript": vi.fn().mockResolvedValue(blocks),
  });
  panel();
  fireEvent.click(await screen.findByRole("button", { name: /^first/ }));
  await screen.findByText("Found three.");
  const toggle = screen.getByRole("button", { name: /^Worked for/ });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
});

it("keeps retrying a finished agent's transcript before falling back to its result", async () => {
  const blocks = [{ kind: "assistant", id: "a1", content: "Final **answer**.", createdAt: "now" }] as MessageBlock[];
  const transcript = vi.fn().mockRejectedValueOnce(new Error("busy")).mockResolvedValueOnce([]).mockResolvedValue(blocks);
  overrideBridge({
    "sessions.getSubagents": vi.fn().mockResolvedValue([item("first", "ended", { result: "# raw result" })]),
    "sessions.getSubAgentTranscript": transcript,
  });
  panel();
  fireEvent.click(await screen.findByRole("button", { name: /^first/ }));
  expect(await screen.findByText("answer", {}, { timeout: 4000 })).toBeInTheDocument();
  expect(transcript).toHaveBeenCalledTimes(3);
  expect(screen.queryByText("raw result")).toBeNull();
}, 8000);

it("opens a focused agent on its trajectory and toggles between trajectory and conversation", async () => {
  const transcript = vi.fn().mockResolvedValue([]);
  overrideBridge({ "sessions.getSubagents": vi.fn().mockResolvedValue([item("first", "ended"), item("second", "ended")]), "sessions.getSubAgentTranscript": transcript });
  panel({ agentId: "second", view: "trajectory", revision: 1 });
  expect(screen.getByRole("status")).toHaveTextContent("正在加载子智能体…");
  const trajectory = await screen.findByTestId("child-trajectory");
  expect(trajectory).toHaveAttribute("data-session", "second");
  expect(trajectory).toHaveAttribute("data-variant", "panel");
  expect(trajectory).toHaveAttribute("data-after", "");
  expect(screen.getByRole("heading", { name: "second" })).toBeInTheDocument();
  expect(transcript).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "返回对话" }));
  expect(screen.queryByTestId("child-trajectory")).toBeNull();
  expect(screen.getByLabelText("子 Agent 执行内容")).toBeInTheDocument();
  await waitFor(() => expect(transcript).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: "查看执行轨迹" }));
  expect(await screen.findByTestId("child-trajectory")).toBeInTheDocument();
  // 回到列表再点进来，默认看对话。
  fireEvent.click(screen.getByRole("button", { name: "返回子 Agent 列表" }));
  fireEvent.click(row("first"));
  await act(async () => {});
  expect(screen.getByRole("button", { name: "查看执行轨迹" })).toBeInTheDocument();
  expect(screen.queryByTestId("child-trajectory")).toBeNull();
});

it("shows where a fork split off and hands the boundary to its trajectory", async () => {
  overrideBridge({
    "sessions.getSubagents": vi.fn().mockResolvedValue([item("branch", "ended", { kind: "fork", preset: undefined, inheritedThroughSeq: 42 })]),
    "sessions.getSubAgentTranscript": vi.fn().mockResolvedValue([]),
  });
  panel({ agentId: "branch", view: "trajectory", revision: 1 });
  expect(await screen.findByText("从主会话 #42 分出")).toBeInTheDocument();
  expect(screen.getByTestId("child-trajectory")).toHaveAttribute("data-after", "42");
});

it("opens a Codex / Claude Code agent like a local one: child session transcript, trajectory toggle, and a one-line engine record entry", async () => {
  const reveal = vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false });
  const transcript = vi.fn().mockResolvedValue([
    { kind: "user", id: "u1", content: "Port the parser.", createdAt: "2026-11-08T00:00:00.000Z" },
    { kind: "tool", id: "tool-1", toolCallId: "c1", toolName: "Bash", title: "pnpm test", status: "completed", createdAt: "2026-11-08T00:00:01.000Z" },
    { kind: "assistant", id: "a1", content: "Ported the **parser**.", createdAt: "2026-11-08T00:00:05.000Z" },
  ] as MessageBlock[]);
  overrideBridge({
    "sessions.getSubagents": vi.fn().mockResolvedValue([item("codex-1", "ended", { kind: "codex", preset: undefined, model: "gpt-5.5", result: "Ported the **parser**.", transcriptPath: "/data/sessions/codex-1/transcript.md", endedAt: "2026-11-04T09:05:09.000Z" })]),
    "sessions.getSubAgentTranscript": transcript,
    "sessions.revealSubagentRecord": reveal,
  });
  panel({ agentId: "codex-1", view: "chat", revision: 1 });
  // 过程来自子会话：和本地子 Agent 同一条读取链路，传的是子会话编号。
  expect(await screen.findByText("parser")).toBeInTheDocument();
  expect(transcript.mock.calls[0][0]).toEqual({ transcriptRef: { kind: "subagent_transcript", sessionId: "parent", agentRunId: "", runId: "codex-1", path: "/data/sessions/codex-1/transcript.md" } });
  expect(screen.getByText("gpt-5.5")).toBeInTheDocument();
  // 记录文件只是一行入口。
  expect(screen.getByText("Codex 记录文件")).toBeInTheDocument();
  expect(screen.getByTitle("/data/sessions/codex-1/transcript.md")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "在文件管理器中显示" }));
  await waitFor(() => expect(reveal).toHaveBeenCalledWith({ sessionId: "parent", agentId: "codex-1" }));
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "在文件管理器中显示" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("找不到这个记录文件");
  // 轨迹：切过去读同一个子会话。
  fireEvent.click(screen.getByRole("button", { name: "查看执行轨迹" }));
  expect(screen.getByTestId("child-trajectory")).toHaveAttribute("data-session", "codex-1");
  expect(screen.getByText("Codex 记录文件")).toBeInTheDocument();
});

it("shows an ended engine agent without child session records as its final reply plus the record entry, with no retry wait", async () => {
  // 老的 Codex / Claude Code 子智能体（后端改装前派出）没有子会话日志：读不到或读到空都直接退回结论。
  const transcript = vi.fn().mockRejectedValueOnce(new Error("Session not found")).mockResolvedValue([]);
  overrideBridge({
    "sessions.getSubagents": vi.fn().mockResolvedValue([
      item("claude-1", "ended", { kind: "claude-code", preset: undefined, result: "Looks **fine**.", transcriptPath: "/home/.claude/projects/p/s.jsonl" }),
      item("codex-1", "ended", { kind: "codex", preset: undefined, result: "Ported **it**.", transcriptPath: "/home/.codex/sessions/r.jsonl" }),
    ]),
    "sessions.getSubAgentTranscript": transcript,
  });
  const view = panel({ agentId: "claude-1", view: "chat", revision: 1 });
  expect(await screen.findByText("fine")).toBeInTheDocument();
  expect(screen.getByText("Claude Code 记录文件")).toBeInTheDocument();
  expect(screen.queryByText(/正在重试|正在加载执行记录/)).toBeNull();
  expect(transcript).toHaveBeenCalledTimes(1);
  view.unmount();
  panel({ agentId: "codex-1", view: "chat", revision: 2 });
  expect(await screen.findByText("it")).toBeInTheDocument();
  expect(screen.getByText("Codex 记录文件")).toBeInTheDocument();
  expect(transcript).toHaveBeenCalledTimes(2);
});

it.each(["Win32", "MacIntel"])("stops a running agent from its detail footer on %s", async platform => {
  const interrupt = vi.fn().mockResolvedValue({ ok: true });
  overrideBridge({
    "sessions.getSubagents": vi.fn().mockResolvedValue([item("scan", "running")]),
    "sessions.getSubAgentTranscript": vi.fn().mockResolvedValue([]),
    "sessions.interruptSubagent": interrupt,
  });
  panel({ agentId: "scan", view: "chat", revision: 1 });
  const os = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  try {
    const stop = await screen.findByRole("button", { name: "停止" });
    expect(stop.closest("footer")?.classList.contains("flex-row-reverse")).toBe(platform === "Win32");
    fireEvent.click(stop);
    await waitFor(() => expect(interrupt).toHaveBeenCalledWith({ sessionId: "parent", agentId: "scan" }));
  } finally { os.mockRestore(); }
});

it("returns to the list with a note when the focused agent is not found", async () => {
  overrideBridge({ "sessions.getSubagents": vi.fn().mockResolvedValue([item("first", "ended")]), "sessions.getSubAgentTranscript": vi.fn().mockResolvedValue([]) });
  panel({ agentId: "gone", view: "trajectory", revision: 1 });
  expect(await screen.findByText("找不到这个子智能体。")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "其他 · 1" })).toBeInTheDocument();
});

it("shows a running agent's live activity, a recent message for 6 seconds with a blue dot, and nothing for external agents", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2026-11-08T10:00:03.000Z") });
  overrideBridge({
    "sessions.getSubagents": vi.fn().mockResolvedValue([
      item("scan", "running", { activity: "正在读取 · transaction.ts" }),
      item("bench", "running", { activity: "正在执行 · node bench.ts", lastMessage: { text: "单写入者约 4.2 万条/秒", at: "2026-11-08T10:00:00.000Z" } }),
      item("port", "running", { kind: "codex", preset: undefined }),
    ]),
    "sessions.getSubAgentTranscript": vi.fn().mockResolvedValue([]),
  });
  try {
    panel();
    expect(await screen.findByRole("group", { name: "运行中 · 3" })).toBeInTheDocument();
    expect(row("scan")).toHaveTextContent("正在读取 · transaction.ts");
    expect(row("bench")).toHaveTextContent("来信：单写入者约 4.2 万条/秒");
    expect(row("bench")).not.toHaveTextContent("正在执行");
    expect(screen.getByText("来信：")).toHaveClass("text-info");
    const dot = screen.getByTestId("subagent-letter-dot");
    expect(dot).toHaveClass("bg-info");
    expect(dot.parentElement?.querySelector(".animate-spin")).toBeNull();
    // 停止按钮照常在这一格里。
    expect(dot.parentElement?.querySelector("button")).toHaveAccessibleName("停止 bench");
    // 外部子智能体没有实时事件：运行中不写第二行。
    expect(row("port")).not.toHaveTextContent(/正在/);
    // 6 秒后恢复动态和转圈（列表每秒轮询）。
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    await waitFor(() => expect(row("bench")).toHaveTextContent("正在执行 · node bench.ts"));
    expect(screen.queryByTestId("subagent-letter-dot")).toBeNull();
  } finally { vi.useRealTimers(); }
});

it("shows a remote session's subagents read-only: no stop button on a running row", async () => {
  overrideBridge({ "sessions.getSubagents": vi.fn().mockResolvedValue([item("scan", "running"), item("done", "ended")]) });
  const remote: RunTarget = { kind: "remote", hostId: "devbox", hostName: "devbox", workspaceId: "w", workspaceName: "api" };
  render(<TooltipProvider><RightPanelProvider initialOpen><RunTargetContext.Provider value={{ target: remote, capabilities: capabilitiesOf(remote), locked: true, readiness: { state: "ready" } }}><SubagentsPanel sessionId="host:devbox:parent" /></RunTargetContext.Provider></RightPanelProvider></TooltipProvider>);
  expect(await screen.findByRole("button", { name: /^scan/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^done/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^停止/ })).toBeNull();
});
