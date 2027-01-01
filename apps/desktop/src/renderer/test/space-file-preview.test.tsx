import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientSessionStore } from "@actspace/client/sessions";
import { createRightPanelStore, RightPanelProvider, useRightPanel } from "../components/right-panel/RightPanelContext";
import { SideChatRuntimeContext, type SideChatRuntimeValue } from "../components/right-panel/side-chat/side-chat-runtime";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { previewTabsOf, spaceRightPanel } from "../components/space/model/space-right-panel";
import { viewActions, viewStore, selectSpaceUi, panelOf } from "../components/space/model/view-store";
import { clearSpaceToast } from "../components/space/toast/space-toast";
import { createLiveRunStore } from "../session/live-runs/live-run-store";
import { createSessionLocalStore } from "../session/session-local-store";
import { createTaskQueueStore } from "../session/task-queue";
import { MARKDOWN_SHOWCASE_IMAGE_PATH } from "../mock/markdown-fixture";
import { mockReadMarkdown, mockStatMarkdown, MOCK_DOCS_SHOWCASE_PATH } from "../mock/docs-fixture";
import { MOCK_SPACE_IDS } from "../mock/space-fixture";
import { SessionProjectionProvider } from "../session";
import { setupBridge } from "./helpers/bridge";
import { TestWorkbenchLayout } from "./helpers/workbench";

/** Space 里点交付卡片、文件名、读文件行：在这个标签自己的右栏打开，和普通会话的右栏互不相见。 */

const SPACE = MOCK_SPACE_IDS.checkout;
const MEMBER = "agt_doc";

/** 普通会话右栏里现在有哪些标签。 */
function OrdinaryProbe() {
  const { tabs, openTab } = useRightPanel();
  return (
    <>
      <output data-testid="ordinary-tabs">{tabs.map((tab) => tab.id).join(",")}</output>
      <button type="button" onClick={() => openTab({ id: "ordinary-image", kind: "image", title: "普通会话的图", src: "data:image/png;base64,x" })}>普通会话开图</button>
    </>
  );
}

function Harness() {
  const [runtime] = useState<SideChatRuntimeValue>(() => ({
    sessionStore: new ClientSessionStore(), liveRuns: createLiveRunStore(), localStore: createSessionLocalStore(), statuses: {},
    parentModelId: "deepseek:deepseek-flash" as SideChatRuntimeValue["parentModelId"], available: true, notice: null,
    open: vi.fn(), list: vi.fn(async () => []), send: vi.fn(), abort: vi.fn(), setMode: vi.fn(), markRead: vi.fn(), rename: vi.fn(),
    retain: () => () => undefined,
    queue: { tasks: createTaskQueueStore(), command: vi.fn(async () => true), refresh: vi.fn(), onCommandFailed: vi.fn() },
  }));
  return (
    <SessionProjectionProvider sessionId={null} store={runtime.sessionStore}>
     <SideChatRuntimeContext.Provider value={runtime}>
      <RightPanelProvider>
        <OrdinaryProbe />
        <TestWorkbenchLayout sessions={[]} activeSessionId={null} title="普通会话" messages={[]} contextSnapshot={null} selectedWorkspaceRoot="/tmp/other" />
      </RightPanelProvider>
     </SideChatRuntimeContext.Provider>
    </SessionProjectionProvider>
  );
}

const panel = () => screen.getByRole("complementary", { name: "Space 右栏" });
/** 右栏展开后才挂载，可能晚一拍。 */
const openedPanel = () => screen.findByRole("complementary", { name: "Space 右栏" });
const storeOf = (tab: string) => spaceRightPanel(SPACE, tab).getValue();
const ui = (tab: string) => panelOf(selectSpaceUi(viewStore.getState(), SPACE), tab);
const originalInnerWidth = window.innerWidth;
const setViewportWidth = (width: number) => Object.defineProperty(window, "innerWidth", { configurable: true, value: width });

const readFile = vi.fn(async ({ relativePath }: { workspaceRoot: string; relativePath: string }) => mockReadMarkdown(relativePath));
const cards = () => screen.findAllByRole("button", { name: `打开 ${MARKDOWN_SHOWCASE_IMAGE_PATH}` });

async function setup(tab: string = COORD_TAB) {
  readFile.mockClear();
  setupBridge({ "workspaces.readFile": readFile }, "space");
  const user = userEvent.setup();
  render(<Harness />);
  const section = await screen.findByRole("region", { name: "Space" });
  await user.click(await within(section).findByRole("button", { name: /结算页改版/ }));
  act(() => viewActions.openTab(SPACE, tab));
  await cards();
  return { user };
}

const openCard = (user: ReturnType<typeof userEvent.setup>, path: string) => user.click(screen.getByRole("button", { name: `打开 ${path}` }));

beforeEach(() => {
  window.history.replaceState(null, "", "?mock=space&pushes=off&deliverables=on");
  window.localStorage.clear();
  setViewportWidth(1600);
  act(() => viewStore.reset());
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  window.localStorage.clear();
  setViewportWidth(originalInnerWidth);
  act(() => { viewStore.reset(); clearSpaceToast(); });
});

describe("Space 里点文件", () => {
  it.each(["看板", "收起", "离开 Space"] as const)("交付卡还在读取时选择「%s」，迟到的图片不改变右栏", async (action) => {
    const { user } = await setup();
    const pending = Promise.withResolvers<void>();
    readFile.mockImplementationOnce(async ({ relativePath }) => {
      await pending.promise;
      return mockReadMarkdown(relativePath);
    });
    await openCard(user, MARKDOWN_SHOWCASE_IMAGE_PATH);
    expect(readFile).toHaveBeenCalledTimes(1);
    if (action === "看板") await user.click(within(await openedPanel()).getByRole("tab", { name: "看板" }));
    else if (action === "收起") act(() => viewActions.setPanelOpen(false));
    else await user.click(screen.getByRole("button", { name: /Agent 名册/ }));

    await act(async () => { pending.resolve(); await pending.promise; });
    expect(viewStore.getState().panelOpen).toBe(action !== "收起");
    expect(ui(COORD_TAB).active).toBe(action === "看板" ? "board" : "members");
    expect(previewTabsOf(storeOf(COORD_TAB).tabs)).toHaveLength(0);
  });

  it("常用面板、会话面板和预览按访问顺序回退，跳过后台已关闭的预览", () => {
    const { openTab, requestCloseTab, keepPreview } = storeOf(MEMBER);
    viewActions.selectPanelTab(SPACE, MEMBER, "board");
    openTab({ id: "a", kind: "image", title: "a", src: "" });
    keepPreview("a");
    openTab({ id: "b", kind: "image", title: "b", src: "" });
    keepPreview("b");
    openTab({ id: "context", kind: "context", title: "上下文" });
    openTab({ id: "c", kind: "image", title: "c", src: "" });
    requestCloseTab("b");
    expect(ui(MEMBER).active).toBe("preview:c");
    requestCloseTab("c");
    expect(ui(MEMBER).active).toBe("context");
    viewActions.closeSessionPanel(SPACE, MEMBER, "context");
    expect(ui(MEMBER).active).toBe("preview:a");
    requestCloseTab("a");
    expect(ui(MEMBER).active).toBe("board");
  });

  it("单击交替看图片和只读文本，关闭后仍回到看板", () => {
    const { openTab, requestCloseTab } = storeOf(MEMBER);
    viewActions.selectPanelTab(SPACE, MEMBER, "board");
    openTab({ id: "a", kind: "image", title: "a", src: "" });
    openTab({ id: "b", kind: "text", title: "b", content: "" });
    openTab({ id: "c", kind: "image", title: "c", src: "" });
    expect(previewTabsOf(storeOf(MEMBER).tabs).map((tab) => tab.id)).toEqual(["c"]);
    expect(storeOf(MEMBER).temporaryPreviewId).toBe("c");
    requestCloseTab("c");
    expect(storeOf(MEMBER).temporaryPreviewId).toBeNull();
    expect(ui(MEMBER).active).toBe("board");
  });

  it("保留时通知订阅者一次，重开已保留项不丢失后台预览，改动标签不被替换", () => {
    const store = spaceRightPanel(SPACE, MEMBER);
    const { openTab, keepPreview, requestCloseTab } = store.getValue();
    const a = { id: "a", kind: "image" as const, title: "a", src: "" };
    openTab(a);
    const snapshot = store.getValue();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    keepPreview("a");
    keepPreview("a");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getValue()).not.toBe(snapshot);
    expect(store.getValue()).toBe(store.getValue());
    unsubscribe();
    openTab({ id: "b", kind: "text", title: "b", content: "" });
    openTab({ id: "review", kind: "turnReview", title: "本轮改动", changes: { files: [], additions: 0, deletions: 0 }, index: 0, revision: 1, sessionId: null });
    openTab({ ...a, src: "updated" });
    expect(store.getValue().temporaryPreviewId).toBe("b");
    openTab({ id: "c", kind: "image", title: "c", src: "" });
    expect(previewTabsOf(store.getValue().tabs).map((tab) => tab.id)).toEqual(["a", "c", "review"]);
    expect(store.getValue().tabs[0]).toEqual({ ...a, src: "updated" });
    requestCloseTab("c");
    expect(ui(MEMBER).active).toBe("preview:a");
  });

  it("同一文件在不同 Space 和成员之间独立保留", () => {
    const a = { id: "a", kind: "image" as const, title: "a", src: "" };
    const b = { ...a, id: "b" };
    const stores = [spaceRightPanel(SPACE, MEMBER), spaceRightPanel(SPACE, COORD_TAB), spaceRightPanel("other", MEMBER)];
    for (const store of stores) store.getValue().openTab(a);
    storeOf(MEMBER).keepPreview("a");
    for (const store of stores) store.getValue().openTab(b);
    expect(stores.map((store) => store.getValue().tabs.map((tab) => tab.id))).toEqual([["a", "b"], ["b"], ["b"]]);
  });

  it("双击交付卡保留，单击其他文件不会替换它", async () => {
    const { user } = await setup(MEMBER);
    await user.dblClick((await cards())[0]);
    await waitFor(() => expect(previewTabsOf(storeOf(MEMBER).tabs)).toHaveLength(1));
    expect(storeOf(MEMBER).temporaryPreviewId).toBeNull();
    expect(readFile).toHaveBeenCalledTimes(1);
    act(() => storeOf(MEMBER).openTab({ id: "next", kind: "text", title: "next", content: "" }));
    expect(within(panel()).getByRole("tab", { name: "arch.svg" })).toBeInTheDocument();
    expect(storeOf(MEMBER).temporaryPreviewId).toBe("next");
  });

  it("Space 交付卡示例图的文件信息与预览一致，不会一打开就报告磁盘变化", () => {
    const { size, mtimeMs } = mockReadMarkdown(MARKDOWN_SHOWCASE_IMAGE_PATH);
    expect(mockStatMarkdown(MARKDOWN_SHOWCASE_IMAGE_PATH)).toEqual({ relativePath: MARKDOWN_SHOWCASE_IMAGE_PATH, size, mtimeMs });
  });

  it("图片交付卡片：收起的右栏展开，开一个可关的预览标签，普通会话右栏没有它", async () => {
    const { user } = await setup();
    act(() => viewActions.setPanelOpen(false));
    await openCard(user, MARKDOWN_SHOWCASE_IMAGE_PATH);
    await waitFor(() => expect(viewStore.getState().panelOpen).toBe(true));
    const tab = await within(await openedPanel()).findByRole("tab", { name: "arch.svg" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(within(panel()).getByRole("img", { name: MARKDOWN_SHOWCASE_IMAGE_PATH })).toBeInTheDocument();
    expect(screen.getByTestId("ordinary-tabs").textContent).toBe("");

    await user.click(within(panel()).getByRole("button", { name: /关闭.*arch\.svg/ }));
    expect(within(panel()).queryByRole("tab", { name: "arch.svg" })).toBeNull();
    expect(ui(COORD_TAB).active).toBe("members");
  });

  it("普通会话逐个打开图片和文本，保留各自的标签", () => {
    const ordinary = createRightPanelStore();
    ordinary.getValue().openTab({ id: "a", title: "a", kind: "image", src: "" });
    ordinary.getValue().openTab({ id: "b", title: "b", kind: "text", content: "" });
    expect(ordinary.getValue().tabs.map((tab) => tab.id)).toEqual(["a", "b"]);
    ordinary.getValue().requestCloseTab("b");
    expect(ordinary.getValue().activeTabId).toBe("a");
  });

  it("普通会话打开的标签不出现在 Space 里", async () => {
    const { user } = await setup();
    await user.click(screen.getByRole("button", { name: "普通会话开图" }));
    expect(screen.getByTestId("ordinary-tabs").textContent).toBe("ordinary-image");
    expect(within(panel()).queryByRole("tab", { name: "普通会话的图" })).toBeNull();
  });

  it("预览标签按成员标签各记一套", async () => {
    const { user } = await setup(MEMBER);
    await openCard(user, MARKDOWN_SHOWCASE_IMAGE_PATH);
    await within(await openedPanel()).findByRole("tab", { name: "arch.svg" });
    act(() => viewActions.activateTab(SPACE, COORD_TAB));
    await cards();
    expect(within(panel()).queryByRole("tab", { name: "arch.svg" })).toBeNull();
    act(() => viewActions.activateTab(SPACE, MEMBER));
    await cards();
    expect(within(panel()).getByRole("tab", { name: "arch.svg" }).getAttribute("aria-selected")).toBe("true");
    expect(previewTabsOf(storeOf(COORD_TAB).tabs)).toEqual([]);
  });

  it("Markdown 交付卡片：打开「文件」里的文档面板并选中；读的是这个会话的执行根，不是普通会话的工作区", async () => {
    const { user } = await setup(MEMBER);
    await openCard(user, MOCK_DOCS_SHOWCASE_PATH);
    expect((await within(await openedPanel()).findByRole("tab", { name: "文件" })).getAttribute("aria-selected")).toBe("true");
    expect(await within(await openedPanel()).findByRole("tree")).toBeInTheDocument();
    expect(storeOf(MEMBER).docsSelectedPath).toBe(MOCK_DOCS_SHOWCASE_PATH);
    await waitFor(() => expect(storeOf(MEMBER).docsDoc).toMatchObject({ relativePath: MOCK_DOCS_SHOWCASE_PATH, status: "ready" }));
    expect(new Set(readFile.mock.calls.map(([params]) => params.workspaceRoot))).toEqual(new Set(["/Users/mock/code/checkout-web"]));
    expect(screen.getByTestId("ordinary-tabs").textContent).toBe("");
  });

  it("成员会话根与 Space 目录不同时，文件预览和成员头部都用该成员自己的根", async () => {
    const customRoot = "/Users/mock/code/personal-worktree";
    readFile.mockClear();
    const handle = setupBridge({ "workspaces.readFile": readFile }, "space");
    const memberSession = [...handle.db.sessions.values()].find((session) => session.space?.spaceId === SPACE && session.ownerAgentId === MEMBER);
    expect(memberSession).toBeDefined();
    memberSession!.workspaceRoot = customRoot;
    const user = userEvent.setup();
    render(<Harness />);
    const section = await screen.findByRole("region", { name: "Space" });
    await user.click(await within(section).findByRole("button", { name: /结算页改版/ }));
    act(() => viewActions.openTab(SPACE, MEMBER));
    await cards();
    await waitFor(() => expect(document.querySelector("[data-member-workdir-path]")?.textContent).toBe(customRoot));
    await openCard(user, MOCK_DOCS_SHOWCASE_PATH);
    await waitFor(() => expect(storeOf(MEMBER).docsDoc).toMatchObject({ relativePath: MOCK_DOCS_SHOWCASE_PATH, status: "ready" }));
    expect(new Set(readFile.mock.calls.map(([params]) => params.workspaceRoot))).toEqual(new Set([customRoot]));
  });

  it("回复里的文件名也走这个标签的右栏", async () => {
    const { user } = await setup(MEMBER);
    await user.click(await screen.findByRole("link", { name: MOCK_DOCS_SHOWCASE_PATH }).catch(() => screen.getByRole("button", { name: MOCK_DOCS_SHOWCASE_PATH })));
    await waitFor(() => expect(storeOf(MEMBER).docsSelectedPath).toBe(MOCK_DOCS_SHOWCASE_PATH));
    expect(ui(MEMBER).active).toBe("files");
    expect(screen.getByTestId("ordinary-tabs").textContent).toBe("");
  });

  it("窄窗口：收起的浮层右栏点图片后展开", async () => {
    setViewportWidth(900);
    const { user } = await setup();
    act(() => viewActions.setPanelOpen(false));
    await openCard(user, MARKDOWN_SHOWCASE_IMAGE_PATH);
    expect(await within(await openedPanel()).findByRole("img", { name: MARKDOWN_SHOWCASE_IMAGE_PATH })).toBeInTheDocument();
    expect(viewStore.getState().panelOpen).toBe(true);
  });

  it("未保存草稿：关「文件」要确认；切 Space 标签再回来草稿还在", async () => {
    const { user } = await setup(MEMBER);
    await openCard(user, MOCK_DOCS_SHOWCASE_PATH);
    await waitFor(() => expect(storeOf(MEMBER).docsDoc?.status).toBe("ready"));
    act(() => storeOf(MEMBER).setDocsDoc((doc) => doc && { ...doc, draft: "# 改过的内容" }));

    await openCard(user, MARKDOWN_SHOWCASE_IMAGE_PATH);
    await waitFor(() => expect(previewTabsOf(storeOf(MEMBER).tabs)).toHaveLength(1));
    act(() => storeOf(MEMBER).openTab({ id: "other", kind: "text", title: "other", content: "" }));
    await user.click(within(panel()).getByRole("tab", { name: "文件" }));
    expect(storeOf(MEMBER).docsDoc?.draft).toBe("# 改过的内容");
    act(() => viewActions.activateTab(SPACE, COORD_TAB));
    await cards();
    act(() => viewActions.activateTab(SPACE, MEMBER));
    await cards();
    await waitFor(() => expect(storeOf(MEMBER).docsDoc?.draft).toBe("# 改过的内容"));

    await user.click(within(panel()).getByRole("button", { name: /关闭.*文件/ }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: /取消|继续编辑/ }));
    expect(ui(MEMBER).active).toBe("files");
    expect(ui(MEMBER).sessionTabs).toContain("files");
    expect(storeOf(MEMBER).docsDoc?.draft).toBe("# 改过的内容");
  });
});
