// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { SPACE_PANELS, SPACE_PANELS_STORAGE_KEY, activePanelOf, panelOf, selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";

const S = "spc_a";
const ui = (spaceId = S) => selectSpaceUi(viewStore.getState(), spaceId);

beforeEach(() => { localStorage.clear(); viewStore.reset(); });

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
  it("协调 Agent 默认不过滤；成员标签默认只看自己；默认打开「成员」", () => {
    expect(panelOf(ui(), COORD_TAB)).toEqual({ sessionTabs: [], active: "members", feedFilter: [] });
    expect(panelOf(ui(), "fe")).toEqual({ sessionTabs: [], active: "members", feedFilter: ["fe"] });
  });

  it("各标签的右栏互不影响", () => {
    viewActions.selectPanelTab(S, "fe", "members");
    viewActions.openSessionPanel(S, "be", "files");
    viewActions.setFeedFilter(S, COORD_TAB, ["fe", "be"]);
    expect(panelOf(ui(), "fe")).toMatchObject({ active: "members", sessionTabs: [], feedFilter: ["fe"] });
    expect(panelOf(ui(), "be")).toMatchObject({ active: "files", sessionTabs: ["files"] });
    expect(panelOf(ui(), COORD_TAB)).toMatchObject({ active: "members", feedFilter: ["fe", "be"] });
    expect(panelOf(ui("spc_other"), "fe").active).toBe("members");
  });

  it("openSessionPanel 重复不加；closeSessionPanel 关掉当前的回到最后一个，没有了回「成员」", () => {
    viewActions.openSessionPanel(S, "fe", "files");
    viewActions.openSessionPanel(S, "fe", "context");
    viewActions.openSessionPanel(S, "fe", "files");
    expect(panelOf(ui(), "fe").sessionTabs).toEqual(["files", "context"]);
    viewActions.closeSessionPanel(S, "fe", "files");
    expect(panelOf(ui(), "fe")).toMatchObject({ sessionTabs: ["context"], active: "context" });
    viewActions.closeSessionPanel(S, "fe", "context");
    expect(panelOf(ui(), "fe")).toMatchObject({ sessionTabs: [], active: "members" });
  });
});

describe("Space 面板的开关：所有 Space 共用，记在本机", () => {
  const active = (tab = COORD_TAB, space = S) => activePanelOf(viewStore.getState(), ui(space), tab);

  it("关掉的在别的标签、别的 Space 也不显示，选中它的换成第一个开着的；重开窗口仍记得", () => {
    viewActions.selectPanelTab(S, "fe", "stats");
    viewActions.closeSpacePanel("stats");
    viewActions.closeSpacePanel("members");
    expect(viewStore.getState().spacePanels).toEqual(["board", "library", "activity", "instructions"]);
    expect(active("fe")).toBe("board");
    expect(active(COORD_TAB, "spc_other")).toBe("board");
    viewStore.reset();
    expect(viewStore.getState().spacePanels).toEqual(["board", "library", "activity", "instructions"]);
  });

  it("重新打开加到最后；全部关掉没有当前面板；坏的存储值回到默认", () => {
    viewActions.closeSpacePanel("members");
    viewActions.openSpacePanel(S, COORD_TAB, "members");
    expect(viewStore.getState().spacePanels).toEqual(["board", "library", "activity", "stats", "instructions", "members"]);
    expect(active()).toBe("members");
    for (const id of SPACE_PANELS) viewActions.closeSpacePanel(id);
    expect(active()).toBeNull();
    viewStore.reset();
    expect(viewStore.getState().spacePanels).toEqual([]);
    localStorage.setItem(SPACE_PANELS_STORAGE_KEY, "{bad");
    viewStore.reset();
    expect(viewStore.getState().spacePanels).toEqual(SPACE_PANELS);
  });

  it("加「指令」面板之前存下的那份里没有它：补在最后，原来关掉的照旧关着；之后关掉它就记住", () => {
    localStorage.setItem("actspace.space.panels.v1", JSON.stringify(["board", "members"]));
    viewStore.reset();
    expect(viewStore.getState().spacePanels).toEqual(["board", "members", "instructions"]);
    viewActions.closeSpacePanel("instructions");
    viewStore.reset();
    expect(viewStore.getState().spacePanels).toEqual(["board", "members"]);
  });

  it("名字菜单的「指令」：关掉过也重新打开并切过去", () => {
    viewActions.closeSpacePanel("instructions");
    viewActions.setPanelOpen(false);
    viewActions.showInstructions(S);
    expect(viewStore.getState()).toMatchObject({ panelOpen: true, spacePanels: ["members", "board", "library", "activity", "stats", "instructions"] });
    expect(active()).toBe("instructions");
  });

  it("关掉看板后从动态跳过去，会重新打开", () => {
    viewActions.closeSpacePanel("board");
    viewActions.showOnBoard(S, { kind: "task", id: "T1" });
    expect(viewStore.getState().spacePanels).toContain("board");
    expect(active()).toBe("board");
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
    expect(panelOf(ui(), COORD_TAB).active).toBe("members");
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

describe("forgetSpace / 设置页", () => {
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
