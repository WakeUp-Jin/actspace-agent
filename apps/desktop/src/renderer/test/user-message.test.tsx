import { act, render, screen, within } from "@testing-library/react";
import { Profiler } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageBlock, ResponseAnnotationReference } from "@actspace/shared";
import { UserMessage } from "../components/messages/UserMessage";
import { ResponseAnnotationContext } from "../components/messages/response-annotation-context";
import { createAnnotationContextValue, makeAnnotation } from "./fixtures/response-annotation-helpers";
import { setupBridge } from "./helpers/bridge";

function makeUserBlock(content: string): Extract<MessageBlock, { kind: "user" }> {
  return {
    kind: "user",
    id: "user-1",
    content,
    createdAt: "2026-07-05T00:00:00.000Z",
  };
}

const LONG_CONTENT = Array.from({ length: 200 }, (_, i) => `第 ${i} 行超长输入`).join("\n");

// jsdom 不做真实布局，scrollHeight 恒为 0；用原型 getter 模拟内容完整高度，顺便数它被读了几次。
let scrollHeightReads = 0;
function mockScrollHeight(value: number) {
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get: () => { scrollHeightReads += 1; return value; },
  });
}

// 用户消息等浏览器排完版、由 ResizeObserver 通知后才量高度。jsdom 里观察器不会自己通知，这个替身照浏览器的规则来：
// 刚开始观察的元素欠一次通知，排完版时发出去；所在的轮被跳过渲染（content-visibility: auto）的，等它被渲染出来才发。
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly owed = new Set<Element>();
  disconnected = false;
  constructor(private readonly callback: ResizeObserverCallback) { FakeResizeObserver.instances.push(this); }
  observe(target: Element) { this.owed.add(target); }
  unobserve(target: Element) { this.owed.delete(target); }
  disconnect() { this.owed.clear(); this.disconnected = true; }
  deliver(rendered?: readonly Element[]) {
    const targets = [...this.owed].filter((target) => !rendered || rendered.includes(target));
    for (const target of targets) this.owed.delete(target);
    if (targets.length > 0) this.callback(targets.map((target) => ({ target }) as ResizeObserverEntry), this as unknown as ResizeObserver);
  }
}

/** 浏览器排完一次版。rendered：只有这几条消息被渲染出来了；不传就是全部。 */
function layOut(rendered?: readonly Element[]) {
  act(() => {
    for (const observer of FakeResizeObserver.instances) observer.deliver(rendered);
  });
}

beforeEach(() => {
  scrollHeightReads = 0;
  FakeResizeObserver.instances = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight;
});

describe("UserMessage", () => {
  it.each([
    { name: "omitted attachments", attachments: undefined },
    { name: "empty attachments", attachments: [] },
  ])("settles pure-text rendering with desktop IPC and $name", async ({ attachments }) => {
    const readSessionArtifact = vi.fn();
    setupBridge({ "sessions.readArtifact": readSessionArtifact });
    let commits = 0;
    const onRender = () => {
      commits += 1;
      // Stop the unfixed feedback loop so the regression fails without hanging the suite.
      if (commits === 20) setupBridge({});
    };
    render(
      <Profiler id="plain-message" onRender={onRender}>
        <UserMessage message={{ ...makeUserBlock("纯文本发送"), attachments }} sessionId="session-1" />
      </Profiler>,
    );
    await act(async () => { await Promise.resolve(); });
    expect(readSessionArtifact).not.toHaveBeenCalled();
    expect(commits).toBeLessThanOrEqual(2);
    const settledCommits = commits;
    await act(async () => { await Promise.resolve(); });
    expect(commits).toBe(settledCommits);
  });

  it("renders short content without collapse interaction", () => {
    mockScrollHeight(40);
    render(<UserMessage message={makeUserBlock("短消息")} />);
    layOut();

    const content = screen.getByText("短消息");
    expect(content.className).toContain("overflow-y-auto");
    expect(content.className).not.toContain("cursor-pointer");
    expect(content).not.toHaveAttribute("aria-expanded");
    expect(document.querySelector(".user-content-fade")).toBeNull();
  });

  it("collapses long content by default with a fade and no scrollbar", () => {
    mockScrollHeight(600);
    render(<UserMessage message={makeUserBlock(LONG_CONTENT)} />);
    layOut();

    const content = screen.getByText(/第 0 行超长输入/);
    expect(content.className).toContain("overflow-hidden");
    expect(content.className).toContain("cursor-pointer");
    expect(content).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(".user-content-fade")).not.toBeNull();
  });

  it("expands on click and stays expanded when clicking the card again", async () => {
    const user = userEvent.setup();
    mockScrollHeight(600);
    render(<UserMessage message={makeUserBlock(LONG_CONTENT)} />);
    layOut();

    const content = screen.getByText(/第 0 行超长输入/);
    await user.click(content);

    expect(content.className).toContain("overflow-y-auto");
    expect(content.className).toContain("max-h-");
    expect(content).toHaveAttribute("aria-expanded", "true");
    expect(document.querySelector(".user-content-fade")).toBeNull();

    // 再点卡片不收起——收起只通过点击卡片外部触发
    await user.click(content);
    expect(content).toHaveAttribute("aria-expanded", "true");
    expect(content.className).toContain("overflow-y-auto");
  });

  it("collapses only when clicking outside the card", async () => {
    const user = userEvent.setup();
    mockScrollHeight(600);
    render(
      <div>
        <UserMessage message={makeUserBlock(LONG_CONTENT)} />
        <button type="button">elsewhere</button>
      </div>,
    );
    layOut();

    const content = screen.getByText(/第 0 行超长输入/);
    await user.click(content);
    expect(content).toHaveAttribute("aria-expanded", "true");

    await user.click(screen.getByRole("button", { name: "elsewhere" }));
    expect(content).toHaveAttribute("aria-expanded", "false");
    expect(content.className).toContain("overflow-hidden");
  });

  it("reads no layout while mounting and measures only the messages the browser has laid out", () => {
    mockScrollHeight(600);
    const total = 60;
    render(
      <>
        {Array.from({ length: total }, (_, index) => (
          <UserMessage key={index} message={{ ...makeUserBlock(`${LONG_CONTENT}\n第 ${index} 条`), id: `user-${index}` }} />
        ))}
      </>,
    );
    const contents = screen.getAllByText(/第 0 行超长输入/);
    expect(contents).toHaveLength(total);
    // 挂载时读一次 scrollHeight，就要把所在的轮强制排版一遍：会话有多少轮就付多少次。
    expect(scrollHeightReads).toBe(0);
    // 还没量过：按折叠高度排版，没有渐隐，也不能点开。
    for (const content of contents) {
      expect(content.className).toContain("overflow-hidden");
      expect(content.className).not.toContain("cursor-pointer");
      expect(content).not.toHaveAttribute("aria-expanded");
    }
    expect(document.querySelector(".user-content-fade")).toBeNull();

    // 只有视口附近的 3 条被渲染出来：只量这 3 条。
    layOut(contents.slice(-3));
    expect(scrollHeightReads).toBe(3);
    expect(document.querySelectorAll(".user-content-fade")).toHaveLength(3);
    expect(contents[total - 1]).toHaveAttribute("aria-expanded", "false");
    expect(contents[0]).not.toHaveAttribute("aria-expanded");

    // 往上滚，其余的被渲染出来时才量。
    layOut();
    expect(scrollHeightReads).toBe(total);
    expect(document.querySelectorAll(".user-content-fade")).toHaveLength(total);
  });

  it("shares one observer across messages and releases it with the last one", () => {
    const messages = (ids: readonly string[]) => <>{ids.map((id) => <UserMessage key={id} message={{ ...makeUserBlock(`消息 ${id}`), id }} />)}</>;
    const view = render(messages(["user-1", "user-2"]));
    expect(FakeResizeObserver.instances).toHaveLength(1);
    const [observer] = FakeResizeObserver.instances;
    expect(observer.owed.size).toBe(2);
    view.rerender(messages(["user-1"]));
    expect(observer.owed.size).toBe(1);
    expect(observer.disconnected).toBe(false);
    view.unmount();
    expect(observer.disconnected).toBe(true);
    expect(FakeResizeObserver.instances).toHaveLength(1);
  });

  it("measures again when the content changes", () => {
    mockScrollHeight(40);
    const view = render(<UserMessage message={makeUserBlock("短消息")} />);
    layOut();
    expect(screen.getByText("短消息")).not.toHaveAttribute("aria-expanded");

    mockScrollHeight(600);
    view.rerender(<UserMessage message={makeUserBlock(LONG_CONTENT)} />);
    layOut();
    const content = screen.getByText(/第 0 行超长输入/);
    expect(content).toHaveAttribute("aria-expanded", "false");
    expect(content.className).toContain("overflow-hidden");
    expect(document.querySelector(".user-content-fade")).not.toBeNull();
  });

  it("opens a sent image attachment through the provided preview action", async () => {
    const user = userEvent.setup();
    const onOpenAttachmentPreview = vi.fn();
    const attachment = {
      id: "attachment-1",
      kind: "image" as const,
      name: "reference.png",
      path: "/tmp/reference.png",
      mimeType: "image/png",
      previewUrl: "data:image/png;base64,preview",
    };

    render(
      <UserMessage
        message={{ ...makeUserBlock("看看这张图"), attachments: [attachment] }}
        onOpenAttachmentPreview={onOpenAttachmentPreview}
      />,
    );

    const previewButton = screen.getByRole("button", { name: "Preview message image reference.png" });
    expect(previewButton).toHaveStyle({ backgroundImage: 'url("data:image/png;base64,preview")' });

    await user.click(previewButton);
    expect(onOpenAttachmentPreview).toHaveBeenCalledWith(attachment);
  });

  it("hydrates a persisted image attachment from the session artifact store", async () => {
    const readSessionArtifact = vi.fn(async () => ({
      name: "reference.png",
      relativePath: "attachment-1",
      mimeType: "image/png" as const,
      size: 68,
      dataUrl: "data:image/png;base64,persisted",
    }));
    const onOpenAttachmentPreview = vi.fn();
    setupBridge({ "sessions.readArtifact": readSessionArtifact });

    const attachment = {
      id: "attachment-1",
      path: "attachment-1",
      kind: "image" as const,
      name: "reference.png",
      mimeType: "image/png",
    };
    render(
      <UserMessage
        message={{ ...makeUserBlock("看看这张图"), attachments: [attachment] }}
        sessionId="session-1"
        onOpenAttachmentPreview={onOpenAttachmentPreview}
      />,
    );

    const previewButton = await screen.findByRole("button", { name: "Preview message image reference.png" });
    expect(readSessionArtifact).toHaveBeenCalledWith({ sessionId: "session-1", artifactPath: "attachment-1" });
    expect(previewButton).toHaveStyle({ backgroundImage: 'url("data:image/png;base64,persisted")' });
    expect(previewButton).not.toBeDisabled();

    await userEvent.click(previewButton);
    expect(onOpenAttachmentPreview).toHaveBeenCalledWith(expect.objectContaining({ previewUrl: "data:image/png;base64,persisted" }));
  });
});

describe("UserMessage sent response annotations", () => {
  const annotated = {
    ...makeUserBlock("请解释"),
    responseAnnotations: [
      makeAnnotation({ annotationId: "a", comment: "为什么这样" }),
      makeAnnotation({ annotationId: "b", assistantMessageId: "v2-9", selectedText: "<b>不是标签</b>" }),
    ],
  };

  it("shows a read-only pill whose card lists excerpts and comments as plain text", async () => {
    render(
      <ResponseAnnotationContext.Provider value={createAnnotationContextValue()}>
        <UserMessage message={annotated} sessionId="session-1" />
      </ResponseAnnotationContext.Provider>,
    );
    const pill = screen.getByRole("button", { name: "2 条批注" });
    expect(pill).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(pill);
    const card = await screen.findByRole("dialog", { name: "已发送的批注" });
    expect(within(card).getAllByRole("listitem")).toHaveLength(2);
    expect(within(card).getByText("为什么这样")).toBeVisible();
    expect(within(card).getByText("<b>不是标签</b>")).toBeVisible();
    expect(card.querySelector("b")).toBeNull();
    // 已发送批注只读：没有编辑 / 删除 / 清空。
    expect(within(card).queryByRole("button", { name: /编辑|删除/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "清空全部批注" })).toBeNull();
  });

  it("locates an available annotation and marks unavailable ones", async () => {
    const locateAnnotation = vi.fn();
    const resolveRange = vi.fn((annotation: ResponseAnnotationReference) => (annotation.annotationId === "a" ? document.createRange() : null));
    render(
      <ResponseAnnotationContext.Provider value={createAnnotationContextValue({ locateAnnotation, resolveRange })}>
        <UserMessage message={annotated} sessionId="session-1" />
      </ResponseAnnotationContext.Provider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "2 条批注" }));
    const card = await screen.findByRole("dialog", { name: "已发送的批注" });
    expect(within(card).getByText("原回复不可用")).toBeVisible();
    expect(within(card).queryByRole("button", { name: "定位第 2 条批注的原文" })).toBeNull();
    await userEvent.click(within(card).getByRole("button", { name: "定位第 1 条批注的原文" }));
    expect(locateAnnotation).toHaveBeenCalledWith(expect.objectContaining({ annotationId: "a" }));
  });

  it("treats every annotation as unavailable without a provider and renders nothing without annotations", async () => {
    const { rerender } = render(<UserMessage message={annotated} sessionId="session-1" />);
    await userEvent.click(screen.getByRole("button", { name: "2 条批注" }));
    const card = await screen.findByRole("dialog", { name: "已发送的批注" });
    expect(within(card).getAllByText("原回复不可用")).toHaveLength(2);
    rerender(<UserMessage message={makeUserBlock("普通消息")} sessionId="session-1" />);
    expect(screen.queryByRole("button", { name: /条批注/ })).toBeNull();
  });

  it("draws no empty card when only annotations were sent", () => {
    const { container } = render(<UserMessage message={{ ...annotated, content: "" }} sessionId="session-1" />);
    expect(screen.getByRole("button", { name: "2 条批注" })).toBeInTheDocument();
    expect(container.querySelector(".user-card")).toBeNull();
  });
});
