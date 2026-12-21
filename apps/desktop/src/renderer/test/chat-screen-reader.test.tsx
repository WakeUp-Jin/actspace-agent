import { act, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import type { MessageBlock, SessionListItem } from "@actspace/shared";
import { TestConversationView } from "./helpers/workbench";
import { TurnView } from "../components/conversation/TurnView";
import type { ConversationTurn } from "../components/conversation/turns";
import { ApprovalCard, ApprovalPath } from "../components/messages/ApprovalParts";
import { DeleteFileBlock } from "../components/messages/DeleteFileBlock";
import { MarkdownProse } from "../components/messages/MarkdownProse";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { LiveAnnouncerProvider } from "../components/ui/LiveAnnouncer";
import { TooltipProvider } from "../components/ui/Tooltip";
import { WindowChromeBar } from "../components/WindowChromeBar";

/**
 * 聊天页的读屏结构（front-中间消息区规范「读屏结构」）：
 * 每轮的提问和回复各有一个看不见的标题，按标题键能在轮次之间跳；一轮结束、审批卡出现时各念一句。
 */

const AT = "2026-12-21T00:00:00.000Z";
type UserBlock = Extract<MessageBlock, { kind: "user" }>;
type Notice = Extract<MessageBlock, { kind: "background_notice" }>;
const user = (content: string, id = "u1"): UserBlock => ({ kind: "user", id, content, createdAt: AT });
const reply = (content: string, id = "a1"): MessageBlock => ({ kind: "assistant", id, content, createdAt: AT });
const notice = (partial: Partial<Notice>): Notice => ({ kind: "background_notice", id: "n1", createdAt: AT, content: "", taskId: "task-1", taskKind: "bash", title: "pnpm test", status: "completed", ...partial });

/** 页面上唯一的那块播报区（会话里别的 `role="status"` 是各自的加载提示）。 */
function announcer(): HTMLElement {
  const regions = screen.getAllByRole("status").filter((node) => node.classList.contains("sr-only"));
  expect(regions).toHaveLength(1);
  return regions[0]!;
}

describe("turn headings", () => {
  function turnView(turn: ConversationTurn, props: Partial<ComponentProps<typeof TurnView>> = {}) {
    return render(
      <TooltipProvider><RightPanelProvider>
        <TurnView turn={turn} isActive={false} sessionId="s" setTurnElement={() => {}} {...props} />
      </RightPanelProvider></TooltipProvider>,
    );
  }
  const headings = (level: number) => screen.queryAllByRole("heading", { level }).map((node) => node.textContent);

  it("names the prompt and the reply of a numbered turn, the reply one level below", () => {
    turnView({ id: "t3", user: user("缓存为什么没清？"), messages: [reply("因为键写错了。")] }, { turnNumber: 3 });
    expect(headings(2)).toEqual(["第 3 轮的提问"]);
    expect(headings(3)).toEqual(["第 3 轮的回复"]);
  });

  it("drops the number when earlier history is not loaded", () => {
    turnView({ id: "t", user: user("缓存为什么没清？"), messages: [reply("因为键写错了。")] });
    expect(headings(2)).toEqual(["提问"]);
    expect(headings(3)).toEqual(["回复"]);
  });

  it("has no reply heading before anything came back", () => {
    turnView({ id: "t", user: user("缓存为什么没清？"), messages: [] }, { turnNumber: 1 });
    expect(headings(2)).toEqual(["第 1 轮的提问"]);
    expect(headings(3)).toEqual([]);
  });

  it("calls a turn woken by a background task 通知 and one woken by a subagent's message 来信", () => {
    const woken = turnView({ id: "n1", user: null, notice: notice({}), messages: [reply("测试都过了。")] });
    expect(headings(2)).toEqual(["通知"]);
    expect(headings(3)).toEqual(["回复"]);
    woken.unmount();
    turnView({ id: "n2", user: null, notice: notice({ taskKind: "agent_message", status: "message", title: "复核提交顺序", content: '<agent_message from="child-1" relation="child">\n只改一处。\n</agent_message>' }), messages: [] });
    expect(headings(2)).toEqual(["来信"]);
  });

  it("leaves a reply that continues without a prompt under the previous prompt's heading", () => {
    turnView({ id: "turn-a9", user: null, messages: [reply("接着上面说。")] });
    expect(headings(2)).toEqual([]);
    expect(headings(3)).toEqual(["回复"]);
  });

  it("gives a compaction divider no heading", () => {
    turnView({ id: "c1", user: null, messages: [{ kind: "context_compaction", id: "c1", status: "completed", removedCount: 12 } as MessageBlock] });
    expect(screen.queryAllByRole("heading")).toEqual([]);
  });

  it("keeps the headings out of sight, out of copied text and out of the message flow", () => {
    const { container } = turnView({ id: "t1", user: user("缓存为什么没清？"), messages: [reply("因为键写错了。")] }, { turnNumber: 1 });
    for (const heading of screen.getAllByRole("heading")) {
      expect(heading).toHaveClass("sr-only", "select-none");
      // `.message-flow > * + *` 按相邻关系加间距，批注按回复根元素里的文字算偏移：标题两边都不能进。
      expect(heading.closest(".message-flow")).toBeNull();
      expect(heading.closest(".turn-prompt")).toBeNull();
    }
    expect(container.querySelector(".turn-body")?.textContent).toBe("因为键写错了。");
  });

  it("ranks the headings a reply writes below the turn's own, keeping their tags", () => {
    turnView({ id: "t1", user: user("怎么改？"), messages: [reply("# 总览\n\n## 改了什么\n\n### 细节\n\n#### 更细\n\n正文。")] }, { turnNumber: 1 });
    // 按二级、三级标题跳，只停在每轮的提问和回复上。
    expect(headings(2)).toEqual(["第 1 轮的提问"]);
    expect(headings(3)).toEqual(["第 1 轮的回复"]);
    expect(headings(4)).toEqual(["总览"]);
    expect(headings(5)).toEqual(["改了什么"]);
    // 读屏软件认的级别最深到六级。
    expect(headings(6)).toEqual(["细节", "更细"]);
    // 样式按标签走，标签不能跟着改。
    expect(screen.getByRole("heading", { name: "总览" }).tagName).toBe("H1");
    expect(screen.getByRole("heading", { name: "更细" }).tagName).toBe("H4");
  });

  it("ranks the footnote section's heading the same way and keeps its id", () => {
    turnView({ id: "t1", user: user("依据是什么？"), messages: [reply("见规范[^1]。\n\n[^1]: 第 4 节。")] }, { turnNumber: 1 });
    const footnotes = screen.getByRole("heading", { name: "脚注" });
    expect(footnotes).toHaveAttribute("aria-level", "5");
    expect(footnotes.id).toMatch(/.+footnote-label$/);
    expect(document.querySelector(`[aria-describedby="${footnotes.id}"]`)).not.toBeNull();
  });

  it("leaves the levels alone for Markdown that is not inside a turn", () => {
    render(<MarkdownProse content={"# 总览\n\n## 改了什么\n\n见规范[^1]。\n\n[^1]: 第 4 节。"} />);
    expect(headings(1)).toEqual(["总览"]);
    expect(headings(2)).toEqual(["改了什么", "脚注"]);
    for (const heading of screen.getAllByRole("heading")) expect(heading).not.toHaveAttribute("aria-level");
  });
});

describe("announcement when a turn ends", () => {
  type Frame = { sessionId?: string; isStreaming: boolean; messages: MessageBlock[] };
  const conversation = ({ sessionId = "session-1", isStreaming, messages }: Frame) => (
    <LiveAnnouncerProvider>
      <RightPanelProvider>
        <TestConversationView contextSnapshot={null} sessionId={sessionId} isStreaming={isStreaming} messages={messages} />
      </RightPanelProvider>
    </LiveAnnouncerProvider>
  );
  async function play(first: Frame, ...rest: Frame[]) {
    const view = render(conversation(first));
    await act(async () => {});
    for (const frame of rest) {
      view.rerender(conversation(frame));
      await act(async () => {});
    }
    return view;
  }
  const ask = user("缓存为什么没清？");

  it("stays silent while the reply streams and reads it once when the run ends", async () => {
    const view = await play(
      { isStreaming: true, messages: [ask] },
      { isStreaming: true, messages: [ask, reply("因为")] },
      { isStreaming: true, messages: [ask, reply("因为键写")] },
    );
    expect(announcer()).toBeEmptyDOMElement();

    const done = { isStreaming: false, messages: [ask, reply("因为键写错了，**两处**都要改。")] };
    view.rerender(conversation(done));
    await act(async () => {});
    expect(announcer().textContent).toBe("回复完成：因为键写错了，两处都要改。");

    // 之后的重渲染（消息对象换新、内容不变）不再念一遍。
    const said = announcer().firstElementChild;
    view.rerender(conversation({ ...done, messages: [...done.messages] }));
    await act(async () => {});
    expect(announcer().firstElementChild).toBe(said);
  });

  it("says nothing when a finished session is opened or another session is switched to", async () => {
    const finished = [ask, reply("因为键写错了。")];
    await play(
      { isStreaming: false, messages: finished },
      { sessionId: "session-2", isStreaming: false, messages: [user("另一个会话", "u9"), reply("另一个回复", "a9")] },
    );
    expect(announcer()).toBeEmptyDOMElement();
  });

  it("says nothing when the user leaves a running session for an idle one", async () => {
    await play(
      { isStreaming: true, messages: [ask, reply("因为")] },
      { sessionId: "session-2", isStreaming: false, messages: [user("另一个会话", "u9"), reply("另一个回复", "a9")] },
    );
    expect(announcer()).toBeEmptyDOMElement();
  });

  it("reads the turn that was running when the next queued prompt is already in the list", async () => {
    await play(
      { isStreaming: true, messages: [ask, reply("因为")] },
      { isStreaming: false, messages: [ask, reply("因为键写错了。"), user("那顺手改掉", "u2")] },
    );
    expect(announcer().textContent).toBe("回复完成：因为键写错了。");
  });

  it("reports a stopped run and a failed run instead of reading the partial reply", async () => {
    const stopped = await play(
      { isStreaming: true, messages: [ask, reply("因为")] },
      { isStreaming: false, messages: [ask, reply("因为"), { kind: "status", id: "s1", content: "Stopped", createdAt: AT, tone: "muted" }] },
    );
    expect(announcer().textContent).toBe("已停止");
    stopped.unmount();

    await play(
      { isStreaming: true, messages: [ask, reply("因为")] },
      { isStreaming: false, messages: [ask, reply("因为"), { kind: "error", id: "e1", title: "rate_limited", content: "模型返回 429，请稍后再试", createdAt: AT, recoverable: true }] },
    );
    expect(announcer().textContent).toBe("运行失败：模型返回 429，请稍后再试");
  });
});

describe("announcement when an approval card appears", () => {
  it("says what is waiting for the user, without the button labels", () => {
    render(
      <LiveAnnouncerProvider>
        <ApprovalCard verb="删除" target={<ApprovalPath path="src/components/a.ts" />} actions={<button type="button">允许</button>} />
      </LiveAnnouncerProvider>,
    );
    expect(announcer().textContent).toBe("等待确认：删除 src/components/a.ts");
    // 卡片的名字和播报用同一个说法。
    expect(screen.getByRole("article", { name: "等待确认" })).toBeInTheDocument();
  });

  it("separates the parts of a title that are laid out side by side", () => {
    render(
      <LiveAnnouncerProvider>
        <ApprovalCard target={<><span>安装依赖</span><span>pnpm, node</span></>} actions={<button type="button">运行</button>} />
      </LiveAnnouncerProvider>,
    );
    expect(announcer().textContent).toBe("等待确认：安装依赖 pnpm, node");
  });

  it("reads the one-line card by its title, leaving the buttons in the same row out", () => {
    render(
      <LiveAnnouncerProvider>
        <ApprovalCard inline verb="修改插件" target={<span>超过 200 行的输出只留首尾</span>} actions={<button type="button">批准</button>} />
      </LiveAnnouncerProvider>,
    );
    expect(announcer().textContent).toBe("等待确认：修改插件 超过 200 行的输出只留首尾");
  });

  it("is wired through the approval blocks of the conversation", async () => {
    const message: Extract<MessageBlock, { kind: "delete" }> = { kind: "delete", id: "d1", createdAt: AT, filePath: "/repo/src/old.ts", status: "pending", approvalRequestId: "req-1" } as Extract<MessageBlock, { kind: "delete" }>;
    render(<LiveAnnouncerProvider><DeleteFileBlock message={message} /></LiveAnnouncerProvider>);
    await act(async () => {});
    expect(announcer().textContent).toBe("等待确认：删除 /repo/src/old.ts");
  });
});

describe("session title in the window chrome", () => {
  const session: SessionListItem = { id: "s-1", title: "会话列表改游标分页", updatedAt: AT, agentRunCount: 1, workspaceRoot: "/repo" };
  function chrome(props: Partial<ComponentProps<typeof WindowChromeBar>>) {
    return render(
      <TooltipProvider delayDuration={0}>
        <WindowChromeBar leftMode="expanded" rightOpen={false} title="会话列表改游标分页" onToggleLeft={() => {}} onToggleRight={() => {}} {...props} />
      </TooltipProvider>,
    );
  }

  it("is the page's level 1 heading when the title opens the session details", () => {
    chrome({ currentSession: session, getSessionPreview: vi.fn(async () => ({ sessionId: "s-1" })) });
    const heading = screen.getByRole("heading", { level: 1, name: "会话列表改游标分页" });
    // 标题里就是原来那个按钮，名字没变。
    expect(within(heading).getByRole("button", { name: "查看会话详情： 会话列表改游标分页" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading")).toHaveLength(1);
  });

  it("stays a plain level 1 heading when there is nothing to preview", () => {
    chrome({});
    expect(screen.getByRole("heading", { level: 1, name: "会话列表改游标分页" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /查看会话详情/ })).toBeNull();
  });
});
