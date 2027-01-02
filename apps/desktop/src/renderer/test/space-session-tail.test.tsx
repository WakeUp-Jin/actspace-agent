import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessageBlock, SpaceDetail } from "@actspace/shared";
import { COORD_TAB } from "../components/space/model/space-selectors";
import type { SpaceModel } from "../components/space/model/space-store";
import { EARLIER_PAGES_PER_REQUEST, REVEAL_TURNS, TAIL_TURNS } from "../components/space/session/space-timeline";
import { SpaceSessionView } from "../components/space/session/SpaceSessionView";
import { MOCK_SPACE_IDS } from "../mock/space-fixture";
import { setupBridge } from "./helpers/bridge";
import { makeModel, makeSpaceQueue } from "./space-panel-fixtures";

const queue = makeSpaceQueue();

// 切到一个标签时只挂消息流末尾一段；更早的往上滚到接近顶部时接上，先挂已经读到的，再读上一页。

const h = vi.hoisted(() => ({
  model: null as unknown as SpaceModel,
  key: "",
  messages: [] as unknown[],
  historyBefore: null as number | null,
  loadEarlier: vi.fn(async (): Promise<boolean> => true),
}));
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => ({ retry: vi.fn(), loadEarlier: vi.fn(async () => true) }),
}));
vi.mock("../session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../session")>()),
  SessionProjectionScope: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useOptionalSessionProjection: () => ({ sessionId: h.key, cell: { status: "ready", error: null }, bridge: null }),
}));
vi.mock("../session/use-session-transcript", () => ({
  useSessionTranscript: () => ({ sessionRecord: { meta: {} }, historyBefore: h.historyBefore, live: { isStreaming: false, isAborting: false, blocks: [] }, messages: h.messages, isCompacting: false }),
}));
vi.mock("../session/session-pages", () => ({ loadEarlier: () => h.loadEarlier() }));
vi.mock("../components/space/session/SpaceDock", () => ({ SpaceDock: () => null }));
vi.mock("../components/conversation/TurnView", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/conversation/TurnView")>()),
  TurnPrompt: ({ turn }: { turn: { id: string } }) => <article data-turn={turn.id} />,
}));
vi.mock("../components/messages/AssistantReply", () => ({ AssistantReply: ({ message }: { message: { id: string } }) => <p data-reply={message.id} /> }));
vi.mock("../components/turn-tail/TurnTail", () => ({ TurnTail: () => null }));
vi.mock("../components/conversation/TurnActions", () => ({ TurnActions: () => null }));
vi.mock("../components/conversation/display-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/conversation/display-settings")>()),
  useSpaceMessageFlow: () => "balanced",
}));
vi.mock("../components/space/session/use-space-openers", () => {
  const openers = { openAttachment: () => undefined, openSubagent: () => undefined, openReadFile: () => undefined, openWorkspaceFile: () => undefined };
  return { useSpaceOpeners: () => openers };
});
vi.mock("../components/space/session/SpaceFileScope", () => ({ SpaceFileScope: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../components/right-panel/side-chat/side-chat-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/right-panel/side-chat/side-chat-runtime")>()),
  useSideChatRuntime: () => ({
    localStore: { get: () => ({}), update: vi.fn(), subscribe: () => () => undefined },
    sessionStore: {},
    queue,
    retain: () => () => undefined,
    markRead: vi.fn(),
    restoreApprovals: vi.fn(async () => undefined),
  }),
}));

const T0 = Date.parse("2026-12-04T10:00:00.000Z");
/** `count` 轮对话，从第 `first` 轮起；一分钟一轮，不出时间分隔。 */
function turns(count: number, first = 0): MessageBlock[] {
  return Array.from({ length: count }, (_, index) => {
    const n = first + index;
    const createdAt = new Date(T0 + n * 60_000).toISOString();
    return [
      { kind: "user", id: `u${n}`, content: `ask ${n}`, createdAt },
      { kind: "assistant", id: `a${n}`, content: `answer ${n}`, createdAt },
    ];
  }).flat() as unknown as MessageBlock[];
}

async function openCoordinator(messages: MessageBlock[], historyBefore: number | null = null) {
  const handle = setupBridge({}, "space");
  const result = await handle.bridge.spaces.get(MOCK_SPACE_IDS.remote);
  if (!result.ok || !result.value) throw new Error("no space");
  // 这里只看轮次：不带成员加入、派活这些块。
  const detail: SpaceDetail = { ...result.value, members: [] };
  h.model = makeModel({ detail });
  h.key = detail.space.coordinator.sessionId;
  h.messages = messages;
  h.historyBefore = historyBefore;
  return render(<SpaceSessionView spaceId={MOCK_SPACE_IDS.remote} tabKey={COORD_TAB} />);
}

const mountedTurns = (view: ReturnType<typeof render>) => Array.from(view.container.querySelectorAll("[data-turn]")).map((node) => node.getAttribute("data-turn"));

afterEach(() => { cleanup(); vi.restoreAllMocks(); h.loadEarlier.mockReset(); h.loadEarlier.mockImplementation(async () => true); });

/** jsdom 不排版：给滚动容器一个视口高度和内容高度。 */
function layout(viewport: number, content: () => number) {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(viewport);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(content);
}

/** 已经停在顶部时再往上滚一下。 */
const wheelUp = () => act(async () => { fireEvent.wheel(screen.getByLabelText("对话消息"), { deltaY: -120 }); });
/** 滚到离顶部 `top` 像素的位置。 */
const scrollTo = (top: number) => act(async () => {
  const scroller = screen.getByLabelText("对话消息");
  scroller.scrollTop = top;
  fireEvent.scroll(scroller);
});

describe("SpaceSessionBody：只挂末尾", () => {
  it("mounts only the last turns of a long tab and shows the rest on request without reading", async () => {
    const view = await openCoordinator(turns(60));
    expect(mountedTurns(view)).toEqual(Array.from({ length: TAIL_TURNS }, (_, index) => `u${60 - TAIL_TURNS + index}`));
    await wheelUp();
    expect(mountedTurns(view)).toHaveLength(TAIL_TURNS + REVEAL_TURNS);
    expect(mountedTurns(view).at(-1)).toBe("u59");
    for (let round = 0; round < 20; round++) await wheelUp();
    expect(mountedTurns(view)).toHaveLength(60);
    expect(h.loadEarlier).not.toHaveBeenCalled();
    // 没有「加载更早的」按钮：往上滚就接上。
    expect(screen.queryByRole("button", { name: /更早/ })).toBeNull();
  });

  it("shows earlier turns when the view is scrolled up near the top, not when it is scrolled down or far from the top", async () => {
    const view = await openCoordinator(turns(60));
    await scrollTo(900);
    await scrollTo(600);
    expect(mountedTurns(view)).toHaveLength(TAIL_TURNS);
    await scrollTo(100);
    expect(mountedTurns(view)).toHaveLength(TAIL_TURNS + REVEAL_TURNS);
    await scrollTo(200);
    expect(mountedTurns(view)).toHaveLength(TAIL_TURNS + REVEAL_TURNS);
  });

  it("reads nothing when the tab opens with content that fills the view", async () => {
    layout(600, () => 2000);
    const view = await openCoordinator(turns(60), 5);
    await act(async () => { await Promise.resolve(); });
    expect(mountedTurns(view)).toHaveLength(TAIL_TURNS);
    expect(h.loadEarlier).not.toHaveBeenCalled();
  });

  it("fills a tab that is shorter than the view: first with what is loaded, then from earlier pages, and stops once it scrolls", async () => {
    // 没有滚动条就没有往上滚这个动作：自己往前补。每轮 100 高，视口 600。
    let view: ReturnType<typeof render> | null = null;
    layout(600, () => (view ? mountedTurns(view).length * 100 : 0));
    h.loadEarlier.mockImplementation(async () => { const pages = h.loadEarlier.mock.calls.length; h.messages = turns(5 + pages, 7 - pages); return true; });
    view = await openCoordinator(turns(5, 7), 5);
    await act(async () => { await Promise.resolve(); });
    // 已经读到的 5 轮先全挂上，还不够，再读：每页带来一轮，读到第 7 轮出现滚动条为止。
    expect(mountedTurns(view)).toHaveLength(7);
    expect(h.loadEarlier).toHaveBeenCalledTimes(2);
  });

  it("stops filling a short tab after a bounded number of pages", async () => {
    // 一页 100 条事件，有的标签读很多页也凑不满一屏。
    layout(600, () => 100);
    await openCoordinator(turns(2, 10), 5);
    await act(async () => { await Promise.resolve(); });
    expect(h.loadEarlier).toHaveBeenCalledTimes(EARLIER_PAGES_PER_REQUEST);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not rebuild a reply that is already shown when an earlier page moves its place in the turn", async () => {
    // 最上面的一轮只读到后半截：回复是「这一轮第 0 段」。补一页后它成了第 1 段，renderKey 跟着变；挂着的那个节点不能换。
    const reply = (index: number) => ({ kind: "assistant", id: "e5", renderKey: `turn:r1:assistant:${index}`, sourceSeq: 5, content: "half answer", createdAt: new Date(T0).toISOString() });
    const view = await openCoordinator([reply(0), ...turns(2, 10)] as unknown as MessageBlock[], 5);
    const shown = view.container.querySelector('[data-reply="e5"]');
    expect(shown).not.toBeNull();
    h.loadEarlier.mockImplementationOnce(async () => {
      h.messages = [
        { kind: "assistant", id: "e2", renderKey: "turn:r1:assistant:0", sourceSeq: 2, content: "earlier words", createdAt: new Date(T0).toISOString() },
        { kind: "bash", id: "s3", sourceSeq: 3, command: "ls", status: "completed", createdAt: new Date(T0).toISOString() },
        reply(1), ...turns(2, 10),
      ];
      return true;
    });
    await wheelUp();
    expect(h.loadEarlier).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('[data-reply="e5"]')).toBe(shown);
  });

  it("reads an earlier page once everything loaded is shown, then shows that page", async () => {
    const view = await openCoordinator(turns(2, 10), 5);
    h.loadEarlier.mockImplementationOnce(async () => { h.messages = turns(12, 0); return true; });
    await wheelUp();
    expect(h.loadEarlier).toHaveBeenCalledTimes(1);
    // 读回 10 轮，这一下只挂离得最近的几轮，其余接着滚。
    expect(mountedTurns(view)).toEqual(Array.from({ length: REVEAL_TURNS + 2 }, (_, index) => `u${10 - REVEAL_TURNS + index}`));
    await wheelUp();
    expect(h.loadEarlier).toHaveBeenCalledTimes(1);
    expect(mountedTurns(view)).toHaveLength(12);
  });

  it("keeps reading pages until one brings something to show", async () => {
    // 窗口从半截切进来：最上面那一轮没有开头。前两页只给它添步骤（收在同一行里，那一行每页都换 key），第三页才带来它的开头。
    const half = (steps: number) => [...Array.from({ length: steps }, (_, index) => ({ kind: "bash", id: `s${steps - index}`, command: "ls", status: "completed", createdAt: new Date(T0).toISOString() })), ...turns(2, 10)] as unknown as MessageBlock[];
    const view = await openCoordinator(half(1), 5);
    expect(mountedTurns(view)).toEqual(["u10", "u11"]);
    h.loadEarlier.mockImplementation(async () => { const page = h.loadEarlier.mock.calls.length; h.messages = page < 3 ? half(page + 1) : turns(3, 9); return true; });
    await wheelUp();
    expect(h.loadEarlier).toHaveBeenCalledTimes(3);
    expect(mountedTurns(view)).toEqual(["u9", "u10", "u11"]);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("stops after a bounded number of pages", async () => {
    await openCoordinator(turns(2, 10), 5);
    h.loadEarlier.mockImplementation(async () => true);
    await wheelUp();
    expect(h.loadEarlier).toHaveBeenCalledTimes(EARLIER_PAGES_PER_REQUEST);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("stops at once when a read fails, and reads again only when asked to retry", async () => {
    const view = await openCoordinator(turns(2, 10), 5);
    h.loadEarlier.mockImplementation(async () => { throw new Error("offline"); });
    await wheelUp();
    expect(h.loadEarlier).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent("更早的消息读取失败");
    // 接着滚不再读：否则每个滚动事件都重读一次。
    await wheelUp();
    await wheelUp();
    expect(h.loadEarlier).toHaveBeenCalledTimes(1);
    h.loadEarlier.mockImplementation(async () => { h.messages = turns(4, 8); return true; });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "重试" })); });
    expect(h.loadEarlier).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mountedTurns(view)).toEqual(["u8", "u9", "u10", "u11"]);
  });
});

describe("Space 长时间停在同一个标签", () => {
  async function longTab() {
    layout(600, () => 9000);
    const view = await openCoordinator(turns(3));
    const scroller = screen.getByLabelText("对话消息");
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return { top: this === scroller ? 0 : -3000, bottom: this === scroller ? 600 : -2900 } as DOMRect;
    });
    h.messages = turns(83);
    await scrollTo(4000);
    await scrollTo(8400);
    return view;
  }
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(800); });
  afterEach(() => { vi.useRealTimers(); window.getSelection()?.removeAllRanges(); });

  it("trims old rows at rest at the bottom and restores them on upward scroll without a read", async () => {
    vi.useFakeTimers();
    const view = await longTab();
    const last = view.container.querySelector('[data-turn="u82"]');
    expect(mountedTurns(view)).toHaveLength(83);
    await settle();
    const kept = mountedTurns(view);
    expect(kept.length).toBeLessThanOrEqual(21);
    expect(kept.length).toBeGreaterThanOrEqual(TAIL_TURNS);
    expect(view.container.querySelector('[data-turn="u82"]')).toBe(last);
    await scrollTo(50);
    expect(mountedTurns(view)).toHaveLength(kept.length + REVEAL_TURNS);
    expect(h.loadEarlier).not.toHaveBeenCalled();
  });

  it("does not trim while reading, selecting text, focusing a message or when the boundary is visible", async () => {
    vi.useFakeTimers();
    const view = await longTab();
    await scrollTo(4000);
    await settle();
    expect(mountedTurns(view)).toHaveLength(83);
    const node = view.container.querySelector<HTMLElement>('[data-turn="u1"]')!;
    node.tabIndex = 0;
    node.focus();
    await scrollTo(8400);
    await settle();
    expect(mountedTurns(view)).toHaveLength(83);
    node.blur();
    const range = document.createRange();
    range.selectNode(node);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    expect(window.getSelection()?.isCollapsed).toBe(false);
    await scrollTo(8400);
    await settle();
    expect(mountedTurns(view)).toHaveLength(83);
    window.getSelection()!.removeAllRanges();
    vi.mocked(Element.prototype.getBoundingClientRect).mockReturnValue({ top: 0, bottom: 600 } as DOMRect);
    await scrollTo(8400);
    await settle();
    expect(mountedTurns(view)).toHaveLength(83);
  });
});
