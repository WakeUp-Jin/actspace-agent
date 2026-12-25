import { act, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { MessageBlock } from "@actspace/shared";
import { TestConversationView } from "./helpers/workbench";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { TooltipProvider } from "../components/ui/Tooltip";
import { replyText } from "./helpers/reply-text";
import { foldedRowCount, MIN_FOLDED_ROWS, RUNNING_TAIL_ROWS } from "../components/messages/ToolActivityGroup";
import { settledPrefixLength } from "../components/conversation/turns";

// 这里验证的是「简化思考过程」关闭时的思考行（标题 `Thinking...`、运行中展开）；开启时见 thinking-compact.test.tsx。
vi.mock("../components/conversation/display-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/conversation/display-settings")>()),
  useSimplifyThinking: () => false,
}));

// 一个含「旁白 content + 多个工具 + 最终回复」的 turn，用来覆盖工具活动组的折叠/展开与最终回复留外行为。
const toolTurn: MessageBlock[] = [
  { kind: "user", id: "user-1", content: "看看项目结构", createdAt: "2026-06-02T00:00:00.000Z" },
  {
    kind: "assistant",
    id: "preamble-1",
    content: "我要调用读取工具看看。",
    createdAt: "2026-06-02T00:00:01.000Z",
  },
  {
    kind: "read",
    id: "read-1",
    filePath: "package.json",
    displayText: "Read package.json",
    status: "completed",
    createdAt: "2026-06-02T00:00:02.000Z",
  },
  {
    kind: "thinking",
    id: "thinking-1",
    title: "Thought 2s",
    content: "需要继续搜索组件引用。",
    collapsedByDefault: true,
    status: "completed",
    createdAt: "2026-06-02T00:00:03.000Z",
  },
  {
    kind: "grep",
    id: "grep-1",
    pattern: "ToolActivityGroup",
    displayText: "Grep ToolActivityGroup",
    status: "completed",
    createdAt: "2026-06-02T00:00:05.000Z",
  },
  {
    kind: "assistant",
    id: "final-1",
    content: "项目是 monorepo 结构，这是最终结论。",
    createdAt: "2026-06-02T00:00:08.000Z",
  },
];

// 纯问答 turn：没有任何工具，不应出现 Worked for 折叠。
const plainTurn: MessageBlock[] = [
  { kind: "user", id: "user-2", content: "你好", createdAt: "2026-06-02T00:00:00.000Z" },
  { kind: "assistant", id: "plain-1", content: "你好，我是 actspace。", createdAt: "2026-06-02T00:00:01.000Z" },
];

const standaloneThinkingTurn: MessageBlock[] = [
  { kind: "user", id: "user-3", content: "先想一下", createdAt: "2026-06-02T00:00:00.000Z" },
  {
    kind: "thinking",
    id: "thinking-standalone",
    title: "Thinking...",
    content: "先整理一下回答思路。",
    collapsedByDefault: false,
    status: "completed",
    createdAt: "2026-06-02T00:00:01.000Z",
  },
  { kind: "assistant", id: "final-3", content: "整理完成。", createdAt: "2026-06-02T00:00:02.000Z" },
];

const thinkingBeforeBashTurn: MessageBlock[] = [
  { kind: "user", id: "user-4", content: "运行命令前先思考", createdAt: "2026-06-02T00:00:00.000Z" },
  {
    kind: "thinking",
    id: "thinking-before-bash",
    title: "Thinking...",
    content: "命令需要先确认上下文。",
    collapsedByDefault: false,
    status: "completed",
    createdAt: "2026-06-02T00:00:01.000Z",
  },
  {
    kind: "bash",
    id: "bash-1",
    command: "pwd",
    title: "Run pwd",
    status: "success",
    createdAt: "2026-06-02T00:00:02.000Z",
  },
  { kind: "assistant", id: "final-4", content: "命令已完成。", createdAt: "2026-06-02T00:00:03.000Z" },
];

function renderConversation(messages: MessageBlock[], isStreaming = false) {
  return render(
    <TooltipProvider delayDuration={0}>
      <RightPanelProvider>
        <TestConversationView messages={messages} contextSnapshot={null} sessionId="session-1" isStreaming={isStreaming} />
      </RightPanelProvider>
    </TooltipProvider>,
  );
}

describe("ToolActivityGroup in ConversationView", () => {
  it("keeps tools adjacent to Thinking when a provider emits no assistant text", async () => {
    const reasoning = "First paragraph.\n\nSecond paragraph.\n";
    const messages: MessageBlock[] = [
      toolTurn[0],
      { ...toolTurn[3], content: reasoning } as MessageBlock,
      { kind: "assistant", id: "empty-text", content: " \n\t", createdAt: toolTurn[3].createdAt },
      toolTurn[2],
      toolTurn[5],
    ];
    const { container } = renderConversation(messages);
    await userEvent.click(screen.getByRole("button", { name: /Worked for/ }));
    const thinking = screen.getByRole("button", { name: "Thought 2s" });
    const row = thinking.closest(".message-flow-item")!;
    expect(row.nextElementSibling?.getAttribute("data-flow-kind")).toBe("process");
    expect(container.querySelectorAll(".assistant-reply")).toHaveLength(1);
    await userEvent.click(thinking);
    expect(row.querySelector("pre")?.textContent).toBe(reasoning);
    expect(screen.getByText("项目是 monorepo 结构，这是最终结论。").isConnected).toBe(true);
  });

  it("collapses the whole process under one Worked toggle and keeps the final reply outside", async () => {
    const user = userEvent.setup();
    renderConversation(toolTurn);

    const toggle = screen.getByRole("button", { name: /Worked for/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    // 最终回复始终在折叠组外，默认可见。
    expect(screen.getByText("项目是 monorepo 结构，这是最终结论。")).toBeInTheDocument();

    // 过程旁白和工具统一折叠。
    expect(screen.queryByText("我要调用读取工具看看。")).not.toBeInTheDocument();
    expect(screen.queryByText("package.json")).not.toBeInTheDocument();

    await user.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("package.json")).toBeInTheDocument();
    expect(screen.getByText("Thought 2s")).toBeInTheDocument();
    expect(screen.getByText("Grep ToolActivityGroup")).toBeInTheDocument();
  });

  it("resets every open tool when the final reply finishes, including failed Bash", async () => {
    const user = userEvent.setup();
    const messages: MessageBlock[] = [
      toolTurn[0],
      { ...toolTurn[3], collapsedByDefault: false } as MessageBlock,
      { ...toolTurn[2], resultPreview: ["read detail"] } as MessageBlock,
      { ...toolTurn[4], resultPreview: ["grep detail"] } as MessageBlock,
      { kind: "web_search", mode: "query", id: "web", createdAt: toolTurn[0].createdAt, displayText: "Searched web", query: "example", status: "completed", contentPreview: "web detail" },
      { ...thinkingBeforeBashTurn[2], status: "failed", stdout: "bash detail" } as MessageBlock,
      toolTurn[5],
    ];
    const view = (active: boolean) => <TooltipProvider><RightPanelProvider>
      <TestConversationView messages={messages} contextSnapshot={null} sessionId="session-1" isStreaming={active} />
    </RightPanelProvider></TooltipProvider>;
    const { rerender } = render(view(true));
    for (const name of ["Show result for Read package.json", "Grep ToolActivityGroup", "Searched web"]) {
      await user.click(screen.getByRole("button", { name }));
    }
    expect(screen.getByText("read detail")).toBeVisible();
    expect(screen.getByText("grep detail")).toBeVisible();
    expect(screen.getByText("web detail")).toBeVisible();
    expect(screen.getByRole("button", { name: "Thought 2s" })).toHaveAttribute("aria-expanded", "true");
    rerender(view(false));
    const worked = screen.getByRole("button", { name: /Worked for/ });
    expect(worked).toHaveAttribute("aria-expanded", "false");
    await user.click(worked);
    for (const button of screen.getAllByRole("button").filter((button) => button !== worked && button.hasAttribute("aria-expanded"))) {
      expect(button).toHaveAttribute("aria-expanded", "false");
    }
    for (const detail of ["read detail", "grep detail", "web detail", "bash detail", "需要继续搜索组件引用。"]) {
      expect(screen.queryByText(detail)).not.toBeInTheDocument();
    }
    await user.click(screen.getByRole("button", { name: "Grep ToolActivityGroup" }));
    rerender(view(false));
    expect(screen.getByText("grep detail")).toBeVisible();
  });

  it("renders the process flat (no toggle, no scroll viewport) while streaming", async () => {
    renderConversation(toolTurn, true);
    await act(async () => {});

    // 执行中不折叠、不出滚动视口：过程行和最终回复都直接可见。
    expect(screen.queryByRole("button", { name: /Worked for/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Tool activity" })).not.toBeInTheDocument();
    expect(screen.getByText(replyText("我要调用读取工具看看。"))).toBeInTheDocument();
    expect(screen.getByText("package.json")).toBeInTheDocument();
    expect(screen.getByText("Grep ToolActivityGroup")).toBeInTheDocument();
    expect(screen.getByText(replyText("项目是 monorepo 结构，这是最终结论。"))).toBeInTheDocument();
  });

  it("shows a run failure as an error line outside the collapsed process", async () => {
    const failure: MessageBlock = { kind: "error", id: "failure-1", title: "LLM_ERROR", content: "Request snapshot contains a non-JSON value.", createdAt: "2026-06-02T00:00:09.000Z", recoverable: false };
    renderConversation([...toolTurn.slice(0, 5), failure]);
    await act(async () => {});
    expect(screen.getByRole("button", { name: /Worked for/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Grep ToolActivityGroup")).not.toBeInTheDocument();
    expect(screen.getByText("Request snapshot contains a non-JSON value.")).toHaveClass("turn-status-line", "is-error");
    // A failure before any request leaves only the user message and the error.
    renderConversation([{ ...plainTurn[0], id: "user-failed" }, { ...failure, id: "failure-2" }]);
    await act(async () => {});
    expect(screen.getAllByText("Request snapshot contains a non-JSON value.")).toHaveLength(2);
  });

  describe("a running turn with many process rows", () => {
    const read = (index: number, status: "completed" | "running" | "pending" = "completed"): MessageBlock => ({
      kind: "read", id: `read-${index}`, filePath: `src/file-${index}.ts`, displayText: `Read file-${index}.ts`, status, createdAt: "2026-06-02T00:00:02.000Z",
    });
    const running = (count: number, patch: (index: number) => MessageBlock = read) => [toolTurn[0], ...Array.from({ length: count }, (_, index) => patch(index))];
    const rows = (container: HTMLElement) => container.querySelectorAll(".message-flow-item").length;

    it("mounts the same number of rows whether the turn has made 40 tool calls or 400", async () => {
      for (const count of [40, 400]) {
        const { container, unmount } = renderConversation(running(count), true);
        await act(async () => {});
        expect(rows(container)).toBe(RUNNING_TAIL_ROWS);
        expect(screen.getByRole("button", { name: `更早的 ${count - RUNNING_TAIL_ROWS} 步` })).toHaveAttribute("aria-expanded", "false");
        // 最近的几行在，最早的不在。
        expect(container).toHaveTextContent(`file-${count - 1}.ts`);
        expect(container).not.toHaveTextContent("file-0.ts");
        unmount();
      }
    });

    it("mounts the earlier rows when the fold is opened, and folds them again", async () => {
      const user = userEvent.setup();
      const { container } = renderConversation(running(40), true);
      await act(async () => {});
      const toggle = screen.getByRole("button", { name: "更早的 30 步" });
      await user.click(toggle);
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(rows(container)).toBe(40);
      expect(container).toHaveTextContent("file-0.ts");
      await user.click(toggle);
      expect(rows(container)).toBe(RUNNING_TAIL_ROWS);
    });

    it("keeps a row that is still running or waiting for approval outside the fold, with everything after it", async () => {
      for (const status of ["running", "pending"] as const) {
        const { container, unmount } = renderConversation(running(40, (index) => read(index, index === 8 ? status : "completed")), true);
        await act(async () => {});
        expect(screen.getByRole("button", { name: "更早的 8 步" })).toBeInTheDocument();
        expect(rows(container)).toBe(32);
        expect(container).toHaveTextContent("file-8.ts");
        unmount();
      }
    });

    it("shows every row while there are only a few more than the tail", async () => {
      const { container } = renderConversation(running(RUNNING_TAIL_ROWS + MIN_FOLDED_ROWS - 1), true);
      await act(async () => {});
      expect(rows(container)).toBe(RUNNING_TAIL_ROWS + MIN_FOLDED_ROWS - 1);
      expect(screen.queryByRole("button", { name: /^更早的/ })).not.toBeInTheDocument();
    });

    it("counts only from the first unsettled row", () => {
      expect(foldedRowCount(40, 40)).toBe(30);
      expect(foldedRowCount(40, 3)).toBe(0);
      expect(foldedRowCount(12, 12)).toBe(0);
      expect(settledPrefixLength([read(0), read(1), read(2, "pending"), read(3)])).toBe(2);
      expect(settledPrefixLength([read(0), toolTurn[1], read(1)])).toBe(3);
    });
  });

  it("does not render a Worked for group for a plain Q&A turn", async () => {
    renderConversation(plainTurn);
    await act(async () => {});

    expect(screen.queryByRole("button", { name: /Worked for/ })).not.toBeInTheDocument();
    expect(screen.getByText("你好，我是 actspace。")).toBeInTheDocument();
  });

  it("includes standalone Thinking in Worked", async () => {
    renderConversation(standaloneThinkingTurn);

    await userEvent.click(screen.getByRole("button", { name: /Worked for/ }));
    const thinkingToggle = screen.getByRole("button", { name: "Thinking..." });
    expect(thinkingToggle).toBeInTheDocument();
    expect(thinkingToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("先整理一下回答思路。")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Explored/ })).not.toBeInTheDocument();
  });

  it("groups Thinking and Bash in one Worked", async () => {
    renderConversation(thinkingBeforeBashTurn);

    await userEvent.click(screen.getByRole("button", { name: /Worked for/ }));
    expect(screen.getByRole("button", { name: "Thinking..." })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Worked for/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Explored/ })).not.toBeInTheDocument();
  });
});
