// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { SpaceDetail } from "@actspace/shared";
import type { SpaceLiveEvent } from "../components/space/model/space-store";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";
import { useSpaceLiveEffects } from "../components/space/use-space-live-effects";
import { COORD, agent, makeDetail, makeEntry, makeMember, makeTask } from "./space-panel-fixtures";

let listener: ((event: SpaceLiveEvent) => void) | null = null;
let detail: SpaceDetail | null = null;
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceLive: (_id: string, handler: (event: SpaceLiveEvent) => void) => { listener = handler; },
  useSpaceModel: () => ({ detail }),
}));
const flights = vi.hoisted(() => ({ play: vi.fn() }));
vi.mock("../components/space/tabs/star-flight", async (importOriginal) => ({ ...(await importOriginal<object>()), playStarFlight: flights.play }));

const S = "spc_test";
const ui = () => selectSpaceUi(viewStore.getState(), S);
const emit = (event: SpaceLiveEvent) => listener?.(event);

beforeEach(() => {
  vi.useFakeTimers();
  viewStore.reset();
  flights.play.mockClear();
  detail = makeDetail([makeMember("fe")]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("useSpaceLiveEffects", () => {
  it("给成员的信：自动把它的标签开在最后，不切走当前标签；并在对话页飞星点", () => {
    viewActions.openSpace(S);
    renderHook(() => useSpaceLiveEffects(S, COORD_TAB));
    emit({ type: "message", entry: makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] }) });
    expect(ui()).toMatchObject({ openTabs: ["fe"], activeTab: COORD_TAB });
    vi.advanceTimersByTime(40);
    expect(flights.play).toHaveBeenCalledWith(COORD_TAB, "fe");
  });

  it("不在这个 Space 的对话页（在设置页或别的 Space）：开标签但不飞", () => {
    viewActions.openSpace("spc_other");
    renderHook(() => useSpaceLiveEffects(S, COORD_TAB));
    emit({ type: "message", entry: makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] }) });
    vi.advanceTimersByTime(100);
    expect(ui().openTabs).toEqual(["fe"]);
    expect(flights.play).not.toHaveBeenCalled();
    viewActions.openSpace(S);
    viewActions.openSettings();
    emit({ type: "message", entry: makeEntry({ kind: "agent", from: COORD, to: [agent("fe")] }) });
    vi.advanceTimersByTime(100);
    expect(flights.play).not.toHaveBeenCalled();
  });

  it("成员被拉进来：开标签并从协调 Agent 飞过去", () => {
    viewActions.openSpace(S);
    renderHook(() => useSpaceLiveEffects(S, COORD_TAB));
    emit({ type: "member-joined", member: makeMember("be") });
    expect(ui().openTabs).toEqual(["be"]);
    vi.advanceTimersByTime(40);
    expect(flights.play).toHaveBeenCalledWith(COORD_TAB, "be");
  });

  it("库变化不开标签，也不触发消息动画", () => {
    viewActions.openSpace(S);
    renderHook(() => useSpaceLiveEffects(S, COORD_TAB));
    emit({ type: "library-changed" });
    vi.advanceTimersByTime(40);
    expect(ui().openTabs).toEqual([]);
    expect(flights.play).not.toHaveBeenCalled();
  });

  it("结果（成员 → 协调 Agent）飞但不开标签", () => {
    viewActions.openSpace(S);
    renderHook(() => useSpaceLiveEffects(S, COORD_TAB));
    emit({ type: "message", entry: makeEntry({ kind: "result", from: agent("fe"), to: [COORD], outcome: "done" }) });
    vi.advanceTimersByTime(40);
    expect(ui().openTabs).toEqual([]);
    expect(flights.play).toHaveBeenCalledWith("fe", COORD_TAB);
  });

  it("看板有新变化：右栏不在看板上亮蓝点", () => {
    viewActions.openSpace(S);
    renderHook(() => useSpaceLiveEffects(S, COORD_TAB));
    emit({ type: "board", change: { type: "task-added", task: makeTask("T1", "fe"), seq: 1, at: "", by: { kind: "coordinator" } } as never });
    expect(ui().boardDot).toBe(true);
  });

  it("当前标签的成员状态是「有结果」时通知后端已看过；其他状态不通知", async () => {
    const viewed = vi.fn(async () => ({ ok: true, value: undefined }));
    const { setupBridge } = await import("./helpers/bridge");
    setupBridge({ "spaces.markViewed": viewed });
    detail = makeDetail([makeMember("fe", { status: "error" })]);
    const hook = renderHook(() => useSpaceLiveEffects(S, "fe"));
    expect(viewed).not.toHaveBeenCalled();
    detail = makeDetail([makeMember("fe", { status: "has-result" })]);
    hook.rerender();
    expect(viewed).toHaveBeenCalledTimes(1);
    expect(viewed).toHaveBeenCalledWith({ spaceId: S, viewId: "ses_fe" });
  });
});
