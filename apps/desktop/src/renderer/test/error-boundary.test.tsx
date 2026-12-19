import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { AppCrashScreen } from "../components/AppCrashScreen";
import { MarkdownProse } from "../components/messages/MarkdownProse";
import { ReplyStreamingContext } from "../components/messages/reply-streaming-context";
import { RightPanel } from "../components/RightPanel";
import { RightPanelProvider, useRightPanel } from "../components/right-panel/RightPanelContext";
import { SettingsPage } from "../components/settings/SettingsPage";
import { ErrorBoundary, RenderFailure } from "../components/ui/ErrorBoundary";

// 三处真实界面各换掉一个叶子，让它在指定内容上抛错；其余内容照常渲染。
const broken = vi.hoisted(() => ({ appearance: true }));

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
  broken.appearance = true;
  window.addEventListener("error", markHandled);
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  window.removeEventListener("error", markHandled);
  errors.mockRestore();
});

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
    // 只有边界自己的一条：哪一块、错误本身、出错的组件。
    expect(errors.mock.calls).toEqual([["[probe] render failed", error, expect.stringContaining("Content")]]);
  });

  it("turns a thrown non-error into an error the fallback can show", () => {
    render(probe(<Content fail="just a string" />));
    expect(screen.getByRole("button", { name: "failed: just a string" })).toBeInTheDocument();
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
