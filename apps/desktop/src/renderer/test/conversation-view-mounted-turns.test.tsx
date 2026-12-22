import { act, fireEvent, render, screen, waitFor, within, type RenderResult } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessageBlock } from "@actspace/shared";
import { MOUNT_STEP, MOUNTED_TURNS, openingTurns } from "../components/conversation/mounted-turns";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";
import { TooltipProvider } from "../components/ui/Tooltip";
import { SessionBrowseContext, type SessionBrowseState } from "../session/SessionBrowseContext";
import { makeAnnotation } from "./fixtures/response-annotation-helpers";
import { TestConversationView } from "./helpers/workbench";

// 会话区只挂载已加载轮次的末尾一段（conversation/mounted-turns.ts）：往上翻挂回、回到底部收回、跳到没挂载的轮。
// jsdom 没有布局，这里给一套假的：每轮一样高，视口固定高，scrollTop 像浏览器一样夹在内容范围里。
// 真实浏览器里的位置稳定由 scripts/test-conversation-scroll.mjs 查。

const VIEWPORT_HEIGHT = 400;
const VIEWPORT_LABEL = "会话消息";
const TURN_SELECTOR = "section.message-turn";

function fakeLayout(turnHeight = 200) {
  let top = 0;
  const isViewport = (element: Element) => element.getAttribute("aria-label") === VIEWPORT_LABEL;
  const turnsIn = (scroller: Element) => Array.from(scroller.querySelectorAll(TURN_SELECTOR));
  const heightOf = (scroller: Element) => turnsIn(scroller).length * turnHeight;
  const clamp = (scroller: Element, value: number) => Math.max(0, Math.min(value, heightOf(scroller) - VIEWPORT_HEIGHT));
  const rect = (y: number, height: number) => ({ top: y, bottom: y + height, left: 0, right: 900, width: 900, height, x: 0, y, toJSON: () => ({}) });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) { return isViewport(this) ? VIEWPORT_HEIGHT : 0; });
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) { return isViewport(this) ? 900 : 0; });
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) { return isViewport(this) ? heightOf(this) : 0; });
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return isViewport(this) ? clamp(this, top) : 0; });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) { if (isViewport(this)) top = clamp(this, value); });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (isViewport(this)) return rect(0, VIEWPORT_HEIGHT);
    const turn = this.closest(TURN_SELECTOR);
    const scroller = turn?.closest(`[aria-label="${VIEWPORT_LABEL}"]`);
    if (!turn || !scroller) return rect(0, 0);
    const y = turnsIn(scroller).indexOf(turn) * turnHeight - scroller.scrollTop;
    return this === turn ? rect(y, turnHeight) : rect(y + 16, 40);
  });
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    const scroller = this.closest(`[aria-label="${VIEWPORT_LABEL}"]`);
    if (!scroller) return;
    // 轮和轮里的内容：这一轮滚到视口顶部；别的（底部锚点）滚到底。
    const turn = this.closest(TURN_SELECTOR);
    scroller.scrollTop = turn ? turnsIn(scroller).indexOf(turn) * turnHeight : scroller.scrollHeight;
  });
}

function turnMessages(count: number, first = 1): MessageBlock[] {
  return Array.from({ length: count }, (_, offset) => {
    const number = first + offset;
    const createdAt = new Date(Date.UTC(2026, 5, 2, 0, 0, number)).toISOString();
    return [
      { kind: "user" as const, id: `user-${number}`, content: `第 ${number} 轮提问`, createdAt },
      { kind: "assistant" as const, id: `assistant-${number}`, content: `第 ${number} 轮回复`, createdAt },
    ];
  }).flat();
}

/** 已经落盘、可以点开编辑的轮。 */
function editableTurnMessages(count: number): MessageBlock[] {
  return turnMessages(count).map((message, index) => {
    const run = Math.floor(index / 2) + 1;
    return { ...message, runId: `run-${run}`, sourceSeq: index + 1, renderKey: `turn:run-${run}:${message.kind}:0` } as MessageBlock;
  });
}

type ConversationOptions = { sessionId?: string; browse?: SessionBrowseState; onResendTurn?: () => Promise<void> };

function conversation(messages: MessageBlock[], { sessionId = "session-1", browse, onResendTurn }: ConversationOptions = {}) {
  const view = (
    <TooltipProvider delayDuration={0}>
      <RightPanelProvider>
        <TestConversationView contextSnapshot={null} sessionId={sessionId} messages={messages} {...(onResendTurn ? { onResendTurn } : null)} />
      </RightPanelProvider>
    </TooltipProvider>
  );
  return browse ? <SessionBrowseContext.Provider value={browse}>{view}</SessionBrowseContext.Provider> : view;
}

/** 打开一个会话，等挂载时发出的读取回来。 */
async function open(messages: MessageBlock[], options?: ConversationOptions) {
  const view = render(conversation(messages, options));
  await act(async () => {});
  return view;
}

/**
 * 这个会话的消息变了，或者换了一个会话。
 * 换会话、回退之后先只挂视口里放得下的几轮，末尾一段剩下的空闲时分批补：等它补齐。
 */
async function update(view: RenderResult, messages: MessageBlock[], options?: ConversationOptions) {
  view.rerender(conversation(messages, options));
  await act(async () => {});
  const tail = Math.min(MOUNTED_TURNS, messages.filter((message) => message.kind === "user").length);
  await waitFor(() => expect(mountedCount()).toBeGreaterThanOrEqual(tail));
}

/** 换到另一个会话，停在第一帧：补齐用的计时器由用例自己推。 */
function switchTo(view: RenderResult, messages: MessageBlock[], sessionId: string) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  view.rerender(conversation(messages, { sessionId }));
}
/** 主线程空下来一次（jsdom 里没有 requestIdleCallback，补齐退回计时器）。 */
function idle() {
  act(() => { vi.advanceTimersByTime(1); });
}

function browseWithEarlier(loadEarlier: () => Promise<void>): SessionBrowseState {
  return {
    groups: [], listLoading: false, listError: null, retryList: vi.fn(), loadMore: vi.fn(),
    messageLoading: false, messageError: null, retryMessages: vi.fn(),
    hasEarlier: true, earlierLoading: false, earlierError: null, loadEarlier,
  };
}

const viewport = () => screen.getByLabelText(VIEWPORT_LABEL);
const mountedCount = () => viewport().querySelectorAll(TURN_SELECTOR).length;
const isMounted = (number: number) => within(viewport()).queryByText(`第 ${number} 轮提问`) !== null;
/** 用户把会话区滚到这个位置。 */
function scrollTo(top: number) {
  viewport().scrollTop = top;
  fireEvent.scroll(viewport());
}
const bottom = () => viewport().scrollHeight - VIEWPORT_HEIGHT;
/** 一次滚动停下来了（滚轮一格、松开滚动条、惯性滚完）。 */
function endScroll() {
  fireEvent(viewport(), new Event("scrollend"));
}
const turnSection = (number: number) => within(viewport()).getByText(`第 ${number} 轮提问`).closest<HTMLElement>(TURN_SELECTOR)!;
const rowsWithoutEntry = (section: HTMLElement) => Array.from(section.querySelectorAll<HTMLElement>(".message-row")).map((row) => row.style.getPropertyValue("animation") === "none");

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.getSelection()?.removeAllRanges();
});

describe("ConversationView mounted turns", () => {
  it("mounts only the last turns of a long session and opens at the bottom", async () => {
    fakeLayout();
    await open(turnMessages(50));
    expect(mountedCount()).toBe(MOUNTED_TURNS);
    expect(isMounted(31)).toBe(true);
    expect(isMounted(30)).toBe(false);
    expect(viewport().scrollTop).toBe(bottom());
    // 导航条照旧列出全部已加载的轮。
    expect(within(screen.getByRole("navigation", { name: "会话轮次导航" })).getAllByRole("button")).toHaveLength(50);
  });

  it("brings earlier turns back a step at a time as the reader scrolls up, and keeps what they are reading in place", async () => {
    fakeLayout();
    const loadEarlier = vi.fn(async () => {});
    await open(turnMessages(50), { browse: browseWithEarlier(loadEarlier) });
    scrollTo(1000);
    expect(mountedCount()).toBe(MOUNTED_TURNS);
    // 离已挂载内容的顶不到一屏：挂回一批，上面多出来的高度加到 scrollTop 上。
    scrollTo(350);
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);
    expect(isMounted(31 - MOUNT_STEP)).toBe(true);
    expect(viewport().scrollTop).toBe(350 + MOUNT_STEP * 200);
    expect(loadEarlier).not.toHaveBeenCalled();
  });

  it("asks the Host for an earlier page only once every loaded turn is mounted", async () => {
    fakeLayout();
    const loadEarlier = vi.fn(async () => {});
    await open(turnMessages(50), { browse: browseWithEarlier(loadEarlier) });
    scrollTo(1000);
    for (let step = 0; mountedCount() < 50 && step < 20; step++) scrollTo(300);
    expect(mountedCount()).toBe(50);
    expect(loadEarlier).not.toHaveBeenCalled();
    scrollTo(200);
    expect(loadEarlier).toHaveBeenCalledTimes(1);
  });

  it("leaves earlier turns unmounted while following the bottom, and until the reader is past the scroll-to-bottom distance", async () => {
    // 每轮 30px：末尾 20 轮只有一屏半，停在底部时离已挂载内容的顶不到一屏。
    fakeLayout(30);
    await open(turnMessages(50));
    expect(viewport().scrollTop).toBe(200);
    // 跟随写入引起的滚动事件不算往上看。
    fireEvent.scroll(viewport());
    expect(mountedCount()).toBe(MOUNTED_TURNS);
    // 往上滚了 40px：还在回底按钮出现的距离以内，浏览器的滚动锚定没开，先不挂。
    scrollTo(160);
    expect(mountedCount()).toBe(MOUNTED_TURNS);
    scrollTo(100);
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);
    expect(viewport().scrollTop).toBe(100 + MOUNT_STEP * 30);
  });

  it("mounts enough turns to leave room to scroll away from the bottom", async () => {
    // 每轮 22px：末尾 20 轮比视口只高出 40px，滚不到回底按钮出现的距离，往上翻就永远等不到挂回。
    fakeLayout(22);
    await open(turnMessages(50));
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);
    expect(viewport().scrollTop).toBe(bottom());
  });

  it("goes back to the tail when a new turn arrives while following the bottom", async () => {
    fakeLayout();
    const view = await open(turnMessages(50));
    scrollTo(1000);
    scrollTo(350);
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);
    // 滚动事件本身不收回（滚动停下来才收，见下面的用例）：挂回来的轮还在。
    scrollTo(bottom());
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);

    await update(view, turnMessages(51));
    expect(mountedCount()).toBe(MOUNTED_TURNS);
    expect(isMounted(32)).toBe(true);
    expect(isMounted(31)).toBe(false);
    expect(viewport().scrollTop).toBe(bottom());
  });

  it("goes back to the tail once the reader is back at the very bottom and the scroll has ended", async () => {
    fakeLayout();
    await open(turnMessages(50));
    scrollTo(1000);
    scrollTo(350);
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);
    // 还在往上看的时候滚动停下来：不收。
    endScroll();
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);

    scrollTo(bottom());
    endScroll();
    expect(mountedCount()).toBe(MOUNTED_TURNS);
    expect(isMounted(31)).toBe(true);
    expect(isMounted(30)).toBe(false);
    expect(viewport().scrollTop).toBe(bottom());
    expect(screen.queryByRole("button", { name: "滚动到底部" })).toBeNull();
    // 收回之后的滚动事件、再停一次，都不把它们挂回来。
    fireEvent.scroll(viewport());
    endScroll();
    expect(mountedCount()).toBe(MOUNTED_TURNS);
  });

  it("leaves the turns mounted when the reader stops short of the very bottom, until the next turn arrives", async () => {
    fakeLayout();
    const view = await open(turnMessages(50));
    scrollTo(1000);
    scrollTo(350);
    // 离底部 40px：已经恢复跟随，但收回之后视图会被拉到最底下，等于替用户滚了一下。
    scrollTo(bottom() - 40);
    endScroll();
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);
    expect(viewport().scrollTop).toBe(bottom() - 40);

    await update(view, turnMessages(51));
    expect(mountedCount()).toBe(MOUNTED_TURNS);
  });

  it("leaves the turns mounted while one of them holds the keyboard focus or a text selection", async () => {
    fakeLayout();
    await open(turnMessages(50));
    scrollTo(1000);
    scrollTo(350);
    // 第 26–30 轮是挂回来的，收回会卸掉它们。
    const copy = within(turnSection(28)).getByRole("button", { name: "复制回复" });
    await act(async () => copy.focus());
    scrollTo(bottom());
    endScroll();
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);
    expect(copy).toHaveFocus();

    // 焦点挪到留下来的轮里，选中的文字还在要卸掉的轮里。
    await act(async () => within(turnSection(40)).getByRole("button", { name: "复制回复" }).focus());
    const selection = window.getSelection()!;
    selection.selectAllChildren(within(turnSection(27)).getByText("第 27 轮回复"));
    expect(selection.toString()).toBe("第 27 轮回复");
    endScroll();
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);

    // 选中的文字也在留下来的轮里：可以收了。
    selection.selectAllChildren(within(turnSection(41)).getByText("第 41 轮回复"));
    endScroll();
    expect(mountedCount()).toBe(MOUNTED_TURNS);
    expect(selection.toString()).toBe("第 41 轮回复");
  });

  it("leaves the turns mounted while a prompt is being edited", async () => {
    fakeLayout();
    await open(editableTurnMessages(50), { onResendTurn: vi.fn(async () => {}) });
    scrollTo(1000);
    scrollTo(350);
    await userEvent.click(within(turnSection(28)).getByText("第 28 轮提问"));
    const editor = screen.getByRole("textbox", { name: "编辑提问内容" });
    await userEvent.type(editor, "，补一句");
    // 焦点离开编辑器（Tab 出去）不取消编辑。
    act(() => editor.blur());
    scrollTo(bottom());
    endScroll();
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);
    expect(screen.getByRole("textbox", { name: "编辑提问内容" })).toHaveValue("第 28 轮提问，补一句");

    // 取消编辑之后，下一次滚动停下来时收回。
    fireEvent.keyDown(screen.getByRole("textbox", { name: "编辑提问内容" }), { key: "Escape" });
    endScroll();
    expect(mountedCount()).toBe(MOUNTED_TURNS);
  });

  it("does not take away turns that were mounted to leave room to scroll", async () => {
    // 每轮 22px：末尾 20 轮自己没有滚动的余地，多挂的 5 轮是自动补上来的。收回它们只会再被补回来。
    fakeLayout(22);
    await open(turnMessages(50));
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);
    const brought = turnSection(26);
    endScroll();
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);
    // 还是原来那个节点：没有先卸掉、再被补回来。
    expect(turnSection(26)).toBe(brought);
  });

  it("still notices the end of a scroll in a conversation that was loading when it opened", async () => {
    fakeLayout();
    // 消息加载出来之前滚动容器不挂载。
    const loading: SessionBrowseState = { ...browseWithEarlier(vi.fn(async () => {})), hasEarlier: false, messageLoading: true };
    const view = await open([], { browse: loading });
    expect(screen.queryByLabelText(VIEWPORT_LABEL)).toBeNull();
    await update(view, turnMessages(50), { browse: { ...loading, messageLoading: false } });
    scrollTo(1000);
    scrollTo(350);
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);
    scrollTo(bottom());
    endScroll();
    expect(mountedCount()).toBe(MOUNTED_TURNS);
  });

  it("keeps the turns the reader brought back when a new turn arrives while they read above", async () => {
    fakeLayout();
    const view = await open(turnMessages(50));
    scrollTo(1000);
    scrollTo(350);
    const reading = viewport().scrollTop;

    await update(view, turnMessages(51));
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP + 1);
    expect(viewport().scrollTop).toBe(reading);
  });

  it("goes back to the tail from the scroll-to-bottom button", async () => {
    fakeLayout();
    await open(turnMessages(50));
    scrollTo(1000);
    scrollTo(350);
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);

    fireEvent.click(screen.getByRole("button", { name: "滚动到底部" }));
    expect(mountedCount()).toBe(MOUNTED_TURNS);
    expect(viewport().scrollTop).toBe(bottom());
    expect(screen.queryByRole("button", { name: "滚动到底部" })).toBeNull();
  });

  it("mounts up to a turn picked in the rail and scrolls to it", async () => {
    fakeLayout();
    await open(turnMessages(50));
    const marker = within(screen.getByRole("navigation", { name: "会话轮次导航" })).getByRole("button", { name: "跳到第 3 轮对话：第 3 轮提问" });
    expect(isMounted(3)).toBe(false);

    fireEvent.click(marker);
    // 第 3 轮到末尾都挂上，它排在最前面、滚到了视口顶部。
    expect(mountedCount()).toBe(48);
    expect(isMounted(3)).toBe(true);
    expect(isMounted(2)).toBe(false);
    expect(viewport().scrollTop).toBe(0);
    expect(marker).toHaveAttribute("aria-current", "location");
    expect(screen.getByRole("button", { name: "滚动到底部" })).toBeInTheDocument();
  });

  it("offers to locate an annotation on an unmounted reply, and mounts its turn when picked", async () => {
    fakeLayout();
    const messages = turnMessages(50);
    const lastPrompt = messages.length - 2;
    const onReply = (number: number, annotationId: string) => makeAnnotation({
      annotationId, assistantMessageId: `assistant-${number}`, selectedText: "轮回复", startOffset: 4, endOffset: 7, prefixContext: `第 ${number} `, suffixContext: "",
    });
    // 最后一轮的提问带两条批注：一条指向第 3 轮的回复（已加载，没挂载），一条指向没加载的回复。
    messages[lastPrompt] = { ...messages[lastPrompt], responseAnnotations: [onReply(3, "early"), onReply(999, "gone")] } as MessageBlock;
    await open(messages);
    expect(isMounted(3)).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: "2 条批注" }));
    const card = await screen.findByRole("dialog", { name: "已发送的批注" });
    expect(within(card).getAllByText("原回复不可用")).toHaveLength(1);
    // 打开卡片只是看一眼，不挂载。
    expect(mountedCount()).toBe(MOUNTED_TURNS);

    await userEvent.click(within(card).getByRole("button", { name: "定位第 1 条批注的原文" }));
    expect(isMounted(3)).toBe(true);
    expect(mountedCount()).toBe(48);
    expect(viewport().scrollTop).toBe(0);
    await act(async () => {});
  });

  it("starts from the tail again in another session", async () => {
    fakeLayout();
    const view = await open(turnMessages(50));
    scrollTo(1000);
    scrollTo(350);
    expect(mountedCount()).toBe(MOUNTED_TURNS + MOUNT_STEP);

    await update(view, turnMessages(60, 101), { sessionId: "session-2" });
    expect(mountedCount()).toBe(MOUNTED_TURNS);
    expect(isMounted(141)).toBe(true);
    expect(isMounted(140)).toBe(false);
  });

  it("opens the next session with the turns that fit the viewport, then fills the tail a step at a time while idle", async () => {
    fakeLayout();
    const view = await open(turnMessages(50));
    switchTo(view, turnMessages(60, 101), "session-2");
    // 视口 400px：最矮的轮放得下 3 轮，再加 1 轮。
    const opening = openingTurns(VIEWPORT_HEIGHT);
    expect(opening).toBe(4);
    expect(mountedCount()).toBe(opening);
    expect(isMounted(157)).toBe(true);
    expect(isMounted(156)).toBe(false);
    expect(viewport().scrollTop).toBe(bottom());

    for (const mounted of [opening + MOUNT_STEP, opening + MOUNT_STEP * 2, opening + MOUNT_STEP * 3, MOUNTED_TURNS]) {
      idle();
      expect(mountedCount()).toBe(mounted);
      // 上面多出来的高度不把视图顶离底部。
      expect(viewport().scrollTop).toBe(bottom());
    }
    expect(isMounted(141)).toBe(true);
    expect(isMounted(140)).toBe(false);
    // 补齐就停。
    idle();
    expect(mountedCount()).toBe(MOUNTED_TURNS);
    // 补上的轮不播入场动画，打开时挂载的轮照常。
    expect(rowsWithoutEntry(turnSection(141))).toEqual([true, true]);
    expect(rowsWithoutEntry(turnSection(160))).toEqual([false, false]);
  });

  it("stops filling the tail once the reader scrolls up, and picks it up when they are back at the bottom", async () => {
    fakeLayout();
    const view = await open(turnMessages(50));
    switchTo(view, turnMessages(60, 101), "session-2");
    idle();
    expect(mountedCount()).toBe(9);
    // 跟随写入引起的滚动事件。
    fireEvent.scroll(viewport());

    // 往上滚了一点：不再跟着底部，上面再变高就没人把视图拉回来了。
    scrollTo(bottom() - 40);
    idle();
    idle();
    expect(mountedCount()).toBe(9);
    expect(viewport().scrollTop).toBe(bottom() - 40);

    scrollTo(bottom());
    endScroll();
    idle();
    expect(mountedCount()).toBe(14);
    idle();
    idle();
    expect(mountedCount()).toBe(MOUNTED_TURNS);
    expect(viewport().scrollTop).toBe(bottom());
  });

  it("brings earlier turns back on scroll while the tail is still being filled", async () => {
    fakeLayout();
    const view = await open(turnMessages(50));
    switchTo(view, turnMessages(60, 101), "session-2");
    expect(mountedCount()).toBe(4);
    fireEvent.scroll(viewport());
    // 补齐之前就往上翻到了已挂载内容的顶附近：照常挂回一批，位置不动。
    scrollTo(300);
    expect(mountedCount()).toBe(4 + MOUNT_STEP);
    expect(viewport().scrollTop).toBe(300 + MOUNT_STEP * 200);
    idle();
    expect(mountedCount()).toBe(4 + MOUNT_STEP);
  });

  it("falls back to the tail when the first mounted turn is rewound away", async () => {
    fakeLayout();
    const view = await open(turnMessages(50));
    expect(isMounted(31)).toBe(true);

    // 回退到第 10 轮：原来挂载的第一轮（第 31 轮）不在了。
    await update(view, turnMessages(10));
    expect(mountedCount()).toBe(10);
    expect(isMounted(1)).toBe(true);
  });

  it("shows turns that were brought back without their entry animation", async () => {
    fakeLayout();
    await open(turnMessages(50));
    scrollTo(1000);
    scrollTo(350);
    const sections = Array.from(viewport().querySelectorAll<HTMLElement>(TURN_SELECTOR));
    const entryOff = (section: HTMLElement) => Array.from(section.querySelectorAll<HTMLElement>(".message-row")).map((row) => row.style.getPropertyValue("animation") === "none");
    // 挂回来的轮早就在会话里，多半马上滚进视野：一行也不播。打开时挂载的轮照常（过了入场的时间才关）。
    expect(entryOff(sections[0]!)).toEqual([true, true]);
    expect(entryOff(sections[MOUNT_STEP]!)).toEqual([false, false]);
  });
});

// 性能守卫（scripts/perf-guards.json 的 mounted-turns-bounded）。上限写死成数字：把末尾一段改大，要连这里一起改。
describe("ConversationView mounted turns stay bounded", () => {
  it.each([60, 200])("opens a %i-turn session with 20 turns mounted", async (count) => {
    fakeLayout();
    await open(turnMessages(count));
    expect(mountedCount()).toBe(20);
  });

  it("still has 20 turns mounted after the reader keeps chatting at the bottom", async () => {
    fakeLayout();
    const loaded = turnMessages(200);
    const view = await open(loaded);
    for (let added = 1; added <= 12; added++) {
      await update(view, [...loaded, ...turnMessages(added, 201)]);
      expect(mountedCount()).toBe(20);
    }
    expect(isMounted(212)).toBe(true);
    expect(isMounted(192)).toBe(false);
  });

  it("goes back to 20 turns mounted in the next session after the reader scrolled far up in this one", async () => {
    fakeLayout();
    const view = await open(turnMessages(60));
    scrollTo(1000);
    for (let step = 0; mountedCount() < 60 && step < 20; step++) scrollTo(300);
    expect(mountedCount()).toBe(60);

    await update(view, turnMessages(200, 1001), { sessionId: "session-2" });
    expect(mountedCount()).toBe(20);
  });

  it("is back at 20 turns mounted after the reader scrolled far up and then all the way back down", async () => {
    fakeLayout();
    await open(turnMessages(200));
    scrollTo(1000);
    for (let step = 0; mountedCount() < 60 && step < 20; step++) scrollTo(300);
    expect(mountedCount()).toBe(60);

    scrollTo(bottom());
    endScroll();
    expect(mountedCount()).toBe(20);
  });
});
