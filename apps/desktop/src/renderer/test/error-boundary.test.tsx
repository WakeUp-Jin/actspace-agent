import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { MessageBlock, SessionListItem } from "@actspace/shared";
import { AppCrashScreen } from "../components/AppCrashScreen";
import { MarkdownProse } from "../components/messages/MarkdownProse";
import { ReplyStreamingContext } from "../components/messages/reply-streaming-context";
import { RightPanel } from "../components/RightPanel";
import { RightPanelProvider, useRightPanel } from "../components/right-panel/RightPanelContext";
import { SettingsPage } from "../components/settings/SettingsPage";
import { ErrorBoundary, RenderFailure } from "../components/ui/ErrorBoundary";
import { TestConversationView, TestSidebar, TestWorkbenchLayout } from "./helpers/workbench";

// 真实界面各换掉一个叶子，让它在指定内容上抛错；其余内容照常渲染。
const broken = vi.hoisted(() => ({ appearance: true, reply: true, prompt: true, sessionRow: true, spaces: false, navigator: false }));

vi.mock("../components/messages/AssistantReply", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/messages/AssistantReply")>();
  return {
    AssistantReply: (props: ComponentProps<typeof actual.AssistantReply>) => {
      if (broken.reply && props.message.content.includes("KAPUT-REPLY")) throw new Error("reply exploded");
      return <actual.AssistantReply {...props} />;
    },
  };
});

vi.mock("../components/messages/UserMessage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/messages/UserMessage")>();
  return {
    ...actual,
    UserMessage: (props: ComponentProps<typeof actual.UserMessage>) => {
      if (broken.prompt && props.message.content.includes("KAPUT-PROMPT")) throw new Error("prompt exploded");
      return <actual.UserMessage {...props} />;
    },
  };
});

vi.mock("../components/conversation/TurnNavigator", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/conversation/TurnNavigator")>();
  return {
    ...actual,
    TurnNavigator: (props: ComponentProps<typeof actual.TurnNavigator>) => {
      if (broken.navigator) throw new Error("navigator exploded");
      return <actual.TurnNavigator {...props} />;
    },
  };
});

vi.mock("../components/sidebar/SessionRow", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/sidebar/SessionRow")>();
  return {
    ...actual,
    SessionRow: (props: ComponentProps<typeof actual.SessionRow>) => {
      if (broken.sessionRow && props.session.title === "KAPUT-SESSION") throw new Error("session row exploded");
      return <actual.SessionRow {...props} />;
    },
  };
});

vi.mock("../components/space/SpaceSidebarSection", () => ({
  SpaceSidebarSection: () => {
    if (broken.spaces) throw new Error("spaces exploded");
    return <p>Space 列表内容</p>;
  },
}));

vi.mock("../components/right-panel/CodeRenderView", () => ({
  CodeRenderView: ({ content }: { content: string }) => {
    if (content === "BOOM") throw new Error("text view exploded");
    return <pre>{content}</pre>;
  },
}));

vi.mock("../components/settings/sections/AppearanceSection", () => ({
  AppearanceSection: () => {
    if (broken.appearance) throw new Error("appearance exploded");
    return <p>外观内容</p>;
  },
}));

vi.mock("../components/messages/markdown/processor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/messages/markdown/processor")>();
  return {
    ...actual,
    renderMarkdown: (...args: Parameters<typeof actual.renderMarkdown>) => {
      if (args[0].includes("BOOM")) throw new Error("markdown exploded");
      return actual.renderMarkdown(...args);
    },
  };
});

// 开发构建的 React 会把渲染错误再抛一次，jsdom 当成未捕获异常打到 stderr。这里的错误都是预期内的，标成已处理；
// 这样 console.error 里只剩边界自己记的那一条。
const markHandled = (event: ErrorEvent) => event.preventDefault();
let errors: MockInstance<typeof console.error>;
beforeEach(() => {
  Object.assign(broken, { appearance: true, reply: true, prompt: true, sessionRow: true, spaces: false, navigator: false });
  window.addEventListener("error", markHandled);
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  window.removeEventListener("error", markHandled);
  errors.mockRestore();
});

/** 某一块的边界记了几次渲染失败，也就是它的内容被渲染了几遍。 */
const attempts = (area: string) => errors.mock.calls.filter(([message]) => message === `[${area}] render failed`).length;

function Content({ fail, children = "content" }: { fail?: unknown; children?: string }) {
  if (fail !== undefined) throw fail;
  return <p>{children}</p>;
}

function probe(child: React.ReactNode, resetKey?: unknown) {
  return (
    <ErrorBoundary area="outer" fallback={() => <p>outer failed</p>}>
      <p>outside</p>
      <ErrorBoundary
        area="probe"
        resetKey={resetKey}
        fallback={({ error, retry }) => <button type="button" onClick={retry}>failed: {error.message}</button>}
      >
        {child}
      </ErrorBoundary>
    </ErrorBoundary>
  );
}

describe("ErrorBoundary", () => {
  it("replaces only the part that failed and logs which area it was", () => {
    const error = new Error("kaput");
    render(probe(<Content fail={error} />));
    expect(screen.getByRole("button", { name: "failed: kaput" })).toBeInTheDocument();
    expect(screen.getByText("outside")).toBeInTheDocument();
    expect(screen.queryByText("outer failed")).toBeNull();
    // 只有边界自己的一条：哪一块、错误的堆栈、出错的组件。堆栈是文本，主进程记日志时才留得下来。
    expect(errors.mock.calls).toEqual([["[probe] render failed", error.stack, expect.stringMatching(/^\nComponent stack:[\s\S]*Content/)]]);
  });

  it("turns a thrown non-error into an error the fallback can show", () => {
    render(probe(<Content fail="just a string" />));
    expect(screen.getByRole("button", { name: "failed: just a string" })).toBeInTheDocument();
    expect(errors.mock.calls).toContainEqual(["[probe] render failed", "just a string", expect.stringContaining("Content")]);
  });

  it("renders the content again on retry, and keeps the fallback while it still fails", async () => {
    let fail: Error | undefined = new Error("flaky");
    const Flaky = () => <Content fail={fail} />;
    render(probe(<Flaky />));
    await userEvent.click(screen.getByRole("button", { name: "failed: flaky" }));
    expect(screen.getByRole("button", { name: "failed: flaky" })).toBeInTheDocument();
    fail = undefined;
    await userEvent.click(screen.getByRole("button", { name: "failed: flaky" }));
    expect(screen.getByText("content")).toBeInTheDocument();
  });

  it("keeps the failure while the reset key is the same and clears it when the key changes", () => {
    const { rerender } = render(probe(<Content fail={new Error("kaput")} />, "a"));
    rerender(probe(<Content>fixed</Content>, "a"));
    expect(screen.getByRole("button", { name: "failed: kaput" })).toBeInTheDocument();
    rerender(probe(<Content>fixed</Content>, "b"));
    expect(screen.getByText("fixed")).toBeInTheDocument();
  });

  it("contains content that fails on the very update that changed the reset key, without trying it twice", () => {
    const { rerender } = render(probe(<Content>first</Content>, "a"));
    rerender(probe(<Content fail={new Error("second is broken")} />, "b"));
    expect(screen.getByRole("button", { name: "failed: second is broken" })).toBeInTheDocument();
    expect(screen.queryByText("outer failed")).toBeNull();
    expect(errors).toHaveBeenCalledTimes(1);
    rerender(probe(<Content fail={new Error("third is broken too")} />, "c"));
    expect(screen.getByRole("button", { name: "failed: third is broken too" })).toBeInTheDocument();
    expect(screen.queryByText("outer failed")).toBeNull();
    expect(errors).toHaveBeenCalledTimes(2);
    rerender(probe(<Content>fourth</Content>, "d"));
    expect(screen.getByText("fourth")).toBeInTheDocument();
  });
});

describe("render failure placeholders", () => {
  it("shows the message with a retry action and keeps the technical details collapsed", async () => {
    const onRetry = vi.fn();
    render(<RenderFailure message="面板出错了" error={new Error("kaput")} onRetry={onRetry} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("面板出错了");
    const details = within(alert).getByText("详情").closest("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(details).toHaveTextContent("kaput");
    await userEvent.click(within(alert).getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("offers a reload when the whole window failed", async () => {
    const onReload = vi.fn();
    render(<AppCrashScreen error={new Error("kaput")} onReload={onReload} />);
    expect(screen.getByRole("heading", { name: "界面出错了" })).toBeInTheDocument();
    expect(screen.getByText("详情").closest("details")).toHaveTextContent("kaput");
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(onReload).toHaveBeenCalledOnce();
  });
});

function OpenTabs() {
  const { openTab } = useRightPanel();
  return (
    <>
      <button type="button" onClick={() => openTab({ id: "file:broken.txt", kind: "text", title: "broken.txt", content: "BOOM" })}>open-broken</button>
      <button type="button" onClick={() => openTab({ id: "file:notes.txt", kind: "text", title: "notes.txt", content: "hello" })}>open-notes</button>
    </>
  );
}

describe("right panel", () => {
  it("keeps the tab strip usable when one tab fails, and shows the next tab normally", async () => {
    const user = userEvent.setup();
    render(<RightPanelProvider><OpenTabs /><RightPanel workspaceRoot="/ws" /></RightPanelProvider>);
    await user.click(screen.getByRole("button", { name: "open-broken" }));

    expect(screen.getByRole("alert")).toHaveTextContent("面板出错了");
    expect(screen.getByRole("tab", { name: "broken.txt" })).toHaveAttribute("aria-selected", "true");
    expect(errors.mock.calls.some(([message]) => message === "[right-panel] render failed")).toBe(true);

    await user.click(screen.getByRole("button", { name: "open-notes" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("hello")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "broken.txt" }));
    expect(screen.getByRole("alert")).toHaveTextContent("面板出错了");
    await user.click(screen.getByRole("tab", { name: "notes.txt" }));
    expect(screen.getByText("hello")).toBeInTheDocument();
  });
});

describe("settings page", () => {
  it("keeps the navigation usable when one page fails, and retries the page on demand", async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    render(<SettingsPage onBack={onBack} initialSection="appearance" />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("这一页出错了");
    expect(errors.mock.calls.some(([message]) => message === "[settings] render failed")).toBe(true);

    await user.click(screen.getByRole("button", { name: "资源占用" }));
    expect(await screen.findByRole("heading", { name: "资源占用" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();

    await user.click(screen.getByRole("button", { name: "外观" }));
    broken.appearance = false;
    await user.click(within(await screen.findByRole("alert")).getByRole("button", { name: "重试" }));
    expect(screen.getByText("外观内容")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回应用" }));
    expect(onBack).toHaveBeenCalledOnce();
  });
});

describe("chat markdown", () => {
  it("falls back to the source text for the reply that failed and leaves the others alone", () => {
    const { container, rerender } = render(<><MarkdownProse content="**fine**" /><MarkdownProse content={"# Title\n\nBOOM **raw**"} /></>);
    expect(container.querySelector("strong")).toHaveTextContent("fine");
    expect(screen.getByRole("alert")).toHaveTextContent("无法渲染这条回复，已显示原文。");
    expect(screen.getByText(/BOOM \*\*raw\*\*/)).toHaveTextContent("# Title BOOM **raw**");
    expect(errors.mock.calls.some(([message]) => message === "[markdown] render failed")).toBe(true);

    rerender(<><MarkdownProse content="**fine**" /><MarkdownProse content="now **rendered**" /></>);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(container.querySelectorAll("strong")[1]).toHaveTextContent("rendered");
  });

  it("does not parse a failed reply again on every chunk while its turn is streaming", async () => {
    const view = (streaming: boolean, content: string) => (
      <ReplyStreamingContext.Provider value={streaming}><MarkdownProse content={content} writing={false} /></ReplyStreamingContext.Provider>
    );
    const { container, rerender } = render(view(true, "BOOM"));
    expect(screen.getByRole("alert")).toBeInTheDocument();

    rerender(view(true, "BOOM and **more**"));
    rerender(view(true, "all **good** now"));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("all **good** now")).toBeInTheDocument();
    const attempts = errors.mock.calls.filter(([message]) => message === "[markdown] render failed").length;
    expect(attempts).toBe(1);

    rerender(view(false, "all **good** now"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(container.querySelector("strong")).toHaveTextContent("good");
  });
});

const at = (second: number) => new Date(Date.UTC(2026, 5, 2, 0, 0, second)).toISOString();
const FIRST_PROMPT: MessageBlock = { kind: "user", id: "user-1", content: "第一问", createdAt: at(0) };
const FIRST_REPLY: MessageBlock = { kind: "assistant", id: "assistant-1", content: "第一答", createdAt: at(1) };
const SECOND_PROMPT: MessageBlock = { kind: "user", id: "user-2", content: "第二问", createdAt: at(2) };
const SECOND_REPLY: MessageBlock = { kind: "assistant", id: "assistant-2", content: "第二答", createdAt: at(3) };
const BROKEN_REPLY: MessageBlock = { kind: "assistant", id: "assistant-broken", content: "KAPUT-REPLY 写到一半", createdAt: at(3) };

function conversation(messages: MessageBlock[], props: Partial<ComponentProps<typeof TestConversationView>> = {}) {
  return <RightPanelProvider><TestConversationView messages={messages} contextSnapshot={null} sessionId="session-1" {...props} /></RightPanelProvider>;
}

describe("conversation turns", () => {
  it("replaces only the reply that failed and keeps its prompt, the other turns and the composer", async () => {
    render(conversation([FIRST_PROMPT, FIRST_REPLY, SECOND_PROMPT, BROKEN_REPLY]));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("这一轮的回复显示出错了");
    expect(screen.getByText("第二问")).toBeInTheDocument();
    expect(screen.getByText("第一答")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "消息输入框" })).toBeInTheDocument();
    expect(attempts("turn-reply")).toBe(1);

    broken.reply = false;
    await userEvent.click(within(alert).getByRole("button", { name: "重试" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("KAPUT-REPLY 写到一半")).toBeInTheDocument();
  });

  it("replaces only the prompt that failed and keeps the reply under it", () => {
    render(conversation([{ ...FIRST_PROMPT, content: "KAPUT-PROMPT" }, FIRST_REPLY, SECOND_PROMPT, SECOND_REPLY]));
    expect(screen.getByRole("alert")).toHaveTextContent("这条消息显示出错了");
    expect(screen.getByText("第一答")).toBeInTheDocument();
    expect(screen.getByText("第二问")).toBeInTheDocument();
    expect(attempts("turn-prompt")).toBe(1);
  });

  it("does not render a failed reply again on every chunk while its turn is streaming, and tries once when the turn ends", () => {
    const chunk = (content: string) => [FIRST_PROMPT, FIRST_REPLY, SECOND_PROMPT, { ...BROKEN_REPLY, content }];
    const { rerender } = render(conversation(chunk("KAPUT-REPLY"), { isStreaming: true }));
    expect(screen.getByRole("alert")).toHaveTextContent("这一轮的回复显示出错了");

    rerender(conversation(chunk("KAPUT-REPLY 写"), { isStreaming: true }));
    broken.reply = false;
    rerender(conversation(chunk("KAPUT-REPLY 写完了"), { isStreaming: true }));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(attempts("turn-reply")).toBe(1);

    rerender(conversation(chunk("KAPUT-REPLY 写完了"), { isStreaming: false }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("KAPUT-REPLY 写完了")).toBeInTheDocument();
  });

  it("does not render a failed reply again when something other than its content changes", () => {
    // 已落盘的提问在会话空闲时可以点开编辑：会话一忙，每一轮的「可编辑」都变，出错的这一轮跟着重渲染，但内容没变。
    const durable = (block: MessageBlock, sourceSeq: number): MessageBlock => ({ ...block, runId: "run-1", sourceSeq });
    const blocks = [durable(FIRST_PROMPT, 1), BROKEN_REPLY, durable(SECOND_PROMPT, 3), SECOND_REPLY];
    // 每次投影都是新数组、新的 turn 对象，消息块还是原来那几个。
    const view = (isStreaming: boolean) => conversation([...blocks], { isStreaming, onResendTurn: async () => {} });
    const { container, rerender } = render(view(false));
    expect(screen.getByRole("alert")).toHaveTextContent("这一轮的回复显示出错了");
    expect(container.querySelectorAll('[data-editable="true"]')).toHaveLength(2);

    rerender(view(true));
    expect(container.querySelectorAll('[data-editable="true"]')).toHaveLength(0);
    rerender(view(false));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(attempts("turn-reply")).toBe(1);
  });
});

const SESSIONS: SessionListItem[] = [
  { id: "a1", title: "Alpha one", workspaceRoot: "/w/alpha", updatedAt: new Date().toISOString(), agentRunCount: 1 },
  { id: "a2", title: "Alpha two", workspaceRoot: "/w/alpha", updatedAt: new Date().toISOString(), agentRunCount: 1 },
];
const BROKEN_SESSION: SessionListItem = { id: "a3", title: "KAPUT-SESSION", workspaceRoot: "/w/alpha", updatedAt: new Date().toISOString(), agentRunCount: 1 };

function sidebar(sessions: SessionListItem[]) {
  return <TestSidebar sessions={sessions} workspaces={[]} activeSessionId={null} mode="expanded" view="chat" />;
}

describe("sidebar", () => {
  it("keeps the entries above, the Space list and 设置 usable when the session list fails, and shows the next list normally", () => {
    const { rerender } = render(sidebar([...SESSIONS, BROKEN_SESSION]));
    expect(screen.getByRole("alert")).toHaveTextContent("会话列表出错了");
    expect(attempts("sidebar-sessions")).toBe(1);
    expect(screen.getByRole("button", { name: /新建会话/ })).toBeInTheDocument();
    expect(screen.getByText("Space 列表内容")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "设置" })).toBeInTheDocument();

    rerender(sidebar(SESSIONS));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Alpha one")).toBeInTheDocument();
  });

  it("keeps the session list usable when the Space list fails, and retries it on demand", async () => {
    broken.spaces = true;
    render(sidebar(SESSIONS));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Space 列表出错了");
    expect(attempts("sidebar-spaces")).toBe(1);
    expect(screen.getByText("Alpha one")).toBeInTheDocument();

    broken.spaces = false;
    await userEvent.click(within(alert).getByRole("button", { name: "重试" }));
    expect(screen.getByText("Space 列表内容")).toBeInTheDocument();
  });
});

describe("main column", () => {
  const workbench = (activeSessionId: string) => (
    <RightPanelProvider>
      <TestWorkbenchLayout
        sessions={SESSIONS}
        activeSessionId={activeSessionId}
        title="Alpha"
        messages={[FIRST_PROMPT, FIRST_REPLY]}
        contextSnapshot={null}
        selectedWorkspaceRoot="/w/alpha"
      />
    </RightPanelProvider>
  );

  it("keeps the sidebar usable when the page in the main column fails, and shows the next session normally", async () => {
    broken.navigator = true;
    const { rerender } = render(workbench("a1"));
    expect(await screen.findByRole("alert")).toHaveTextContent("这一页出错了");
    expect(attempts("main")).toBe(1);
    expect(screen.queryByRole("textbox", { name: "消息输入框" })).toBeNull();
    expect(within(screen.getByRole("navigation", { name: "会话" })).getByText("Alpha two")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看执行轨迹" })).toBeInTheDocument();

    broken.navigator = false;
    rerender(workbench("a2"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByText("第一答")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "消息输入框" })).toBeInTheDocument();
  });

  it("renders the page again on retry", async () => {
    broken.navigator = true;
    render(workbench("a1"));
    const alert = await screen.findByRole("alert");
    broken.navigator = false;
    await userEvent.click(within(alert).getByRole("button", { name: "重试" }));
    expect(screen.getByText("第一答")).toBeInTheDocument();
  });
});
