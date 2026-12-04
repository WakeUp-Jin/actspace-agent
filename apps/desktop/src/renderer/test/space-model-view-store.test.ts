import { beforeEach, describe, expect, it } from "vitest";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { panelOf, selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";

const S = "spc_a";
const ui = (spaceId = S) => selectSpaceUi(viewStore.getState(), spaceId);

beforeEach(() => viewStore.reset());

describe("panelOf 返回稳定引用", () => {
  it("没记过的标签每次拿到同一个默认对象（useSyncExternalStore 的选择器会返回它，不稳定会死循环）", () => {
    expect(panelOf(ui(), COORD_TAB)).toBe(panelOf(ui(), COORD_TAB));
    expect(panelOf(ui(), "fe")).toBe(panelOf(ui("other"), "fe"));
    expect(panelOf(ui(), "fe").feedFilter).toEqual(["fe"]);
    expect(panelOf(ui(), COORD_TAB).feedFilter).toEqual([]);
  });
});

describe("openSpace / openTab / ensureTabOpen / closeTab", () => {
  it("openSpace 进对话页；给了成员就同时打开并切过去；协调 Agent 只切不进 openTabs", () => {
    viewActions.openSpace(S);
    expect(viewStore.getState()).toMatchObject({ spaceId: S, screen: "chat" });
    expect(ui().openTabs).toEqual([]);
    viewActions.openSpace(S, "fe");
    expect(ui()).toMatchObject({ openTabs: ["fe"], activeTab: "fe" });
    viewActions.openSpace(S, COORD_TAB);
    expect(ui()).toMatchObject({ openTabs: ["fe"], activeTab: COORD_TAB });
  });

  it("openSpace 离开设置页并清掉设置目标", () => {
    viewActions.openSettings("subscriptions", { kind: "subscription", id: "s1" });
    viewActions.openSpace(S);
    expect(viewStore.getState()).toMatchObject({ screen: "chat", settingsTarget: null });
  });

  it("openTab 按打开顺序追加、重复不加、切过去；回到聊天页", () => {
    viewActions.openSettings();
    viewActions.openTab(S, "fe");
    viewActions.openTab(S, "be");
    viewActions.openTab(S, "fe");
    expect(ui().openTabs).toEqual(["fe", "be"]);
    expect(ui().activeTab).toBe("fe");
    expect(viewStore.getState().screen).toBe("chat");
  });

  it("ensureTabOpen 开在最后但不切走正在看的标签；协调 Agent 忽略；已开的不变", () => {
    viewActions.openTab(S, "fe");
    viewActions.ensureTabOpen(S, "be");
    expect(ui()).toMatchObject({ openTabs: ["fe", "be"], activeTab: "fe" });
    const before = viewStore.getState();
    viewActions.ensureTabOpen(S, "be");
    viewActions.ensureTabOpen(S, COORD_TAB);
    expect(viewStore.getState()).toBe(before);
  });

  it("closeTab：协调 Agent 不能关；关掉正在看的切回协调 Agent；关别的不动当前", () => {
    viewActions.openTab(S, "fe");
    viewActions.openTab(S, "be");
    const before = viewStore.getState();
    viewActions.closeTab(S, COORD_TAB);
    expect(viewStore.getState()).toBe(before);
    viewActions.closeTab(S, "fe");
    expect(ui()).toMatchObject({ openTabs: ["be"], activeTab: "be" });
    viewActions.closeTab(S, "be");
    expect(ui()).toMatchObject({ openTabs: [], activeTab: COORD_TAB });
    const after = viewStore.getState();
    viewActions.closeTab(S, "nobody");
    expect(viewStore.getState()).toBe(after);
  });

  it("closeOtherTabs 只留一个", () => {
    for (const key of ["a", "b", "c"]) viewActions.openTab(S, key);
    viewActions.closeOtherTabs(S, "b");
    expect(ui().openTabs).toEqual(["b"]);
    expect(ui().activeTab).toBe("b");
  });

  it("每个 Space 各有一套标签状态", () => {
    viewActions.openTab("spc_a", "fe");
    viewActions.openTab("spc_b", "be");
    expect(ui("spc_a").openTabs).toEqual(["fe"]);
    expect(ui("spc_b").openTabs).toEqual(["be"]);
    expect(selectSpaceUi(viewStore.getState(), null).openTabs).toEqual([]);
  });
});

describe("每个 (space, tab) 一套右栏状态", () => {
  it("协调 Agent 默认不过滤；成员标签默认只看自己；默认打开「动态」", () => {
    expect(panelOf(ui(), COORD_TAB)).toEqual({ sessionTabs: [], active: "activity", feedFilter: [] });
    expect(panelOf(ui(), "fe")).toEqual({ sessionTabs: [], active: "activity", feedFilter: ["fe"] });
  });

  it("各标签的右栏互不影响", () => {
    viewActions.selectPanelTab(S, "fe", "members");
    viewActions.openSessionPanel(S, "be", "files");
    viewActions.setFeedFilter(S, COORD_TAB, ["fe", "be"]);
    expect(panelOf(ui(), "fe")).toMatchObject({ active: "members", sessionTabs: [], feedFilter: ["fe"] });
    expect(panelOf(ui(), "be")).toMatchObject({ active: "files", sessionTabs: ["files"] });
    expect(panelOf(ui(), COORD_TAB)).toMatchObject({ active: "activity", feedFilter: ["fe", "be"] });
    expect(panelOf(ui("spc_other"), "fe").active).toBe("activity");
  });

  it("openSessionPanel 重复不加；closeSessionPanel 关掉当前的回到最后一个，没有了回「动态」", () => {
    viewActions.openSessionPanel(S, "fe", "review");
    viewActions.openSessionPanel(S, "fe", "context");
    viewActions.openSessionPanel(S, "fe", "review");
    expect(panelOf(ui(), "fe").sessionTabs).toEqual(["review", "context"]);
    viewActions.closeSessionPanel(S, "fe", "review");
    expect(panelOf(ui(), "fe")).toMatchObject({ sessionTabs: ["context"], active: "context" });
    viewActions.closeSessionPanel(S, "fe", "context");
    expect(panelOf(ui(), "fe")).toMatchObject({ sessionTabs: [], active: "activity" });
  });
});

describe("看板：showOnBoard / markBoardChanged / selectPanelTab", () => {
  it("showOnBoard：打开右栏、当前标签切到看板、清蓝点、记高亮（nonce 递增）", () => {
    viewActions.openTab(S, "fe");
    viewActions.setPanelOpen(false);
    viewActions.markBoardChanged(S);
    expect(ui().boardDot).toBe(true);
    viewActions.showOnBoard(S, { kind: "task", id: "T1" });
    const first = ui().highlight;
    expect(viewStore.getState().panelOpen).toBe(true);
    expect(panelOf(ui(), "fe").active).toBe("board");
    expect(panelOf(ui(), COORD_TAB).active).toBe("activity");
    expect(ui().boardDot).toBe(false);
    expect(first).toMatchObject({ kind: "task", id: "T1" });
    viewActions.showOnBoard(S, { kind: "task", id: "T1" });
    expect(ui().highlight!.nonce).toBeGreaterThan(first!.nonce);
  });

  it("markBoardChanged：当前标签的右栏在看板上且开着，不亮点；否则亮", () => {
    viewActions.markBoardChanged(S);
    expect(ui().boardDot).toBe(true);
    viewActions.selectPanelTab(S, COORD_TAB, "board");
    expect(ui().boardDot).toBe(false);
    viewActions.markBoardChanged(S);
    expect(ui().boardDot).toBe(false);
    viewActions.setPanelOpen(false);
    viewActions.markBoardChanged(S);
    expect(ui().boardDot).toBe(true);
  });

  it("markBoardChanged 只看当前标签：别的标签在看板上不算", () => {
    viewActions.openTab(S, "fe");
    viewActions.selectPanelTab(S, COORD_TAB, "board");
    viewActions.markBoardChanged(S);
    expect(ui().boardDot).toBe(true);
  });

  it("selectPanelTab 切到看板清蓝点；切到别的不清", () => {
    viewActions.markBoardChanged(S);
    viewActions.selectPanelTab(S, COORD_TAB, "members");
    expect(ui().boardDot).toBe(true);
    viewActions.selectPanelTab(S, COORD_TAB, "board");
    expect(ui().boardDot).toBe(false);
  });

  it("highlightMessage / clearHighlight", () => {
    viewActions.highlightMessage(S, "m1");
    expect(ui().highlight).toMatchObject({ kind: "message", id: "m1" });
    viewActions.clearHighlight(S);
    expect(ui().highlight).toBeNull();
    const before = viewStore.getState();
    viewActions.clearHighlight(S);
    expect(viewStore.getState()).toBe(before);
  });
});

describe("forgetSpace / focusCoordinator / expandArchived / 设置页", () => {
  it("forgetSpace 删掉那个 Space 的界面状态；正在看它就退出；没有的不动", () => {
    viewActions.openSpace(S, "fe");
    viewActions.openTab("spc_b", "be");
    viewActions.forgetSpace(S);
    expect(viewStore.getState().spaceId).toBeNull();
    expect(viewStore.getState().spaces[S]).toBeUndefined();
    expect(ui("spc_b").openTabs).toEqual(["be"]);
    const before = viewStore.getState();
    viewActions.forgetSpace("spc_nothing");
    expect(viewStore.getState()).toBe(before);
  });

  it("forgetSpace 不是当前 Space 时保持当前不变", () => {
    viewActions.openSpace("spc_b");
    viewActions.openTab(S, "fe");
    viewActions.forgetSpace(S);
    expect(viewStore.getState().spaceId).toBe("spc_b");
  });

  it("focusCoordinator 切到协调 Agent 标签、回聊天页、composerFocus +1", () => {
    viewActions.openTab(S, "fe");
    viewActions.openSettings();
    const n = viewStore.getState().composerFocus;
    viewActions.focusCoordinator(S);
    expect(ui().activeTab).toBe(COORD_TAB);
    expect(viewStore.getState()).toMatchObject({ screen: "chat", composerFocus: n + 1 });
    viewActions.focusCoordinator(S);
    expect(viewStore.getState().composerFocus).toBe(n + 2);
  });

  it("expandArchived 计数 +1", () => {
    viewActions.expandArchived();
    viewActions.expandArchived();
    expect(viewStore.getState().archivedExpand).toBe(2);
  });

  it("设置页：打开、切分区清目标、关闭", () => {
    viewActions.openSettings("subscriptions", { kind: "new-subscription", proposalId: "p1" });
    expect(viewStore.getState()).toMatchObject({ screen: "settings", settingsSection: "subscriptions" });
    expect(viewStore.getState().settingsTarget).toEqual({ kind: "new-subscription", proposalId: "p1" });
    viewActions.setSettingsSection("members");
    expect(viewStore.getState()).toMatchObject({ settingsSection: "members", settingsTarget: null });
    viewActions.closeSettings();
    expect(viewStore.getState().screen).toBe("chat");
  });

  it("没变的动作不通知订阅者", () => {
    let calls = 0;
    const off = viewStore.subscribe(() => { calls += 1; });
    viewActions.setPanelOpen(true);
    viewActions.closeSettings();
    expect(calls).toBe(0);
    viewActions.setPanelOpen(false);
    expect(calls).toBe(1);
    off();
  });
});
