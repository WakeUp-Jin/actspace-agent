import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessageBlock, SpaceDetail } from "@actspace/shared";
import { COORD_TAB } from "../components/space/model/space-selectors";
import type { SpaceModel } from "../components/space/model/space-store";
import { EARLIER_PAGES_PER_CLICK, REVEAL_TURNS, TAIL_TURNS } from "../components/space/session/space-timeline";
import { SpaceSessionView } from "../components/space/session/SpaceSessionView";
import { MOCK_SPACE_IDS } from "../mock/space-fixture";
import { setupBridge } from "./helpers/bridge";
import { makeModel } from "./space-panel-fixtures";

// 切到一个标签时只挂消息流末尾一段；更早的点「加载更早的」再挂，读回的一页也是点了才挂。

const h = vi.hoisted(() => ({
  model: null as unknown as SpaceModel,
  key: "",
  messages: [] as unknown[],
  historyBefore: null as number | null,
  loadEarlier: vi.fn(async () => undefined),
}));
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => ({ retry: vi.fn(), loadEarlier: vi.fn(async () => undefined) }),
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

afterEach(() => { cleanup(); h.loadEarlier.mockReset(); h.loadEarlier.mockImplementation(async () => undefined); });

describe("SpaceSessionBody：只挂末尾", () => {
  it("mounts only the last turns of a long tab and shows the rest on request without reading", async () => {
    const view = await openCoordinator(turns(60));
    expect(mountedTurns(view)).toEqual(Array.from({ length: TAIL_TURNS }, (_, index) => `u${60 - TAIL_TURNS + index}`));
    fireEvent.click(screen.getByRole("button", { name: "加载更早的" }));
    expect(mountedTurns(view).length).toBeGreaterThan(TAIL_TURNS);
    expect(mountedTurns(view).at(-1)).toBe("u59");
    expect(h.loadEarlier).not.toHaveBeenCalled();
    for (let round = 0; round < 20 && screen.queryByRole("button", { name: "加载更早的" }); round++) fireEvent.click(screen.getByRole("button", { name: "加载更早的" }));
    expect(mountedTurns(view)).toHaveLength(60);
    expect(screen.queryByRole("button", { name: "加载更早的" })).toBeNull();
  });

  it("shows everything and no button when the tab is short", async () => {
    const view = await openCoordinator(turns(TAIL_TURNS));
    expect(mountedTurns(view)).toHaveLength(TAIL_TURNS);
    expect(screen.queryByRole("button", { name: "加载更早的" })).toBeNull();
  });

  it("reads an earlier page once everything loaded is shown, then shows that page", async () => {
    const view = await openCoordinator(turns(2, 10), 5);
    expect(mountedTurns(view)).toEqual(["u10", "u11"]);
    h.loadEarlier.mockImplementationOnce(async () => { h.messages = turns(12, 0); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "加载更早的" })); });
    expect(h.loadEarlier).toHaveBeenCalledTimes(1);
    // 读回 10 轮，这一下只挂离得最近的几轮，其余接着点。
    expect(mountedTurns(view)).toEqual(Array.from({ length: REVEAL_TURNS + 2 }, (_, index) => `u${10 - REVEAL_TURNS + index}`));
    fireEvent.click(screen.getByRole("button", { name: "加载更早的" }));
    expect(h.loadEarlier).toHaveBeenCalledTimes(1);
    expect(mountedTurns(view)).toHaveLength(12);
  });

  it("keeps reading pages until one brings something to show", async () => {
    // 窗口从半截切进来：最上面那一轮没有开头。前两页只给它添步骤（收在同一行里，那一行每页都换 key），第三页才带来它的开头。
    const half = (steps: number) => [...Array.from({ length: steps }, (_, index) => ({ kind: "bash", id: `s${steps - index}`, command: "ls", status: "completed", createdAt: new Date(T0).toISOString() })), ...turns(2, 10)] as unknown as MessageBlock[];
    const view = await openCoordinator(half(1), 5);
    expect(mountedTurns(view)).toEqual(["u10", "u11"]);
    h.loadEarlier.mockImplementation(async () => { const page = h.loadEarlier.mock.calls.length; h.messages = page < 3 ? half(page + 1) : turns(3, 9); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "加载更早的" })); });
    expect(h.loadEarlier).toHaveBeenCalledTimes(3);
    expect(mountedTurns(view)).toEqual(["u9", "u10", "u11"]);
    expect(screen.getByRole("button", { name: "加载更早的" }).hasAttribute("disabled")).toBe(false);
  });

  it("stops after a bounded number of pages, and at once when a read fails", async () => {
    await openCoordinator(turns(2, 10), 5);
    h.loadEarlier.mockImplementation(async () => undefined);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "加载更早的" })); });
    expect(h.loadEarlier).toHaveBeenCalledTimes(EARLIER_PAGES_PER_CLICK);
    h.loadEarlier.mockClear();
    h.loadEarlier.mockImplementation(async () => { throw new Error("offline"); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "加载更早的" })); });
    expect(h.loadEarlier).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "加载更早的" }).hasAttribute("disabled")).toBe(false);
  });
});
