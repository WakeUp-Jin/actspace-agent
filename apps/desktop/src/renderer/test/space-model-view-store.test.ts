// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { SPACE_PANELS, activePanelOf, panelOf, selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";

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
    expect(panelOf(ui(), COORD_TAB)).toEqual({ temporary: [], sessionTabs: [], active: "members", recent: [], feedFilter: [] });
    expect(panelOf(ui(), "fe")).toEqual({ temporary: [], sessionTabs: [], active: "members", recent: [], feedFilter: ["fe"] });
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

  it("不同 Space、协调 Agent 和成员各自回到自己的上一项", () => {
    viewActions.openSpace(S);
    viewActions.selectPanelTab(S, COORD_TAB, "board");
    viewActions.openSessionPanel(S, COORD_TAB, "context");
    viewActions.selectPanelTab(S, "fe", "activity");
    viewActions.openSessionPanel(S, "fe", "context");
    viewActions.selectPanelTab("other", "fe", "stats");
    viewActions.openSessionPanel("other", "fe", "context");
    viewActions.markBoardChanged(S);
    viewActions.closeSessionPanel(S, "fe", "context");
    expect(panelOf(ui(), "fe").active).toBe("activity");
    expect(ui().boardDot).toBe(true);
    viewActions.closeSessionPanel(S, COORD_TAB, "context");
    expect(panelOf(ui(), COORD_TAB).active).toBe("board");
    expect(ui().boardDot).toBe(false);
    viewActions.closeSessionPanel("other", "fe", "context");
    expect(panelOf(ui("other"), "fe").active).toBe("stats");
  });

  it("关掉的常用面板在其他 Space 重新添加后不恢复旧访问记录", () => {
    viewActions.selectPanelTab(S, "fe", "activity");
    viewActions.selectPanelTab(S, "fe", "library");
    viewActions.openSessionPanel(S, "fe", "files");
    viewActions.closeSpacePanel(S, "library");
    viewActions.openSpacePanel("other", "fe", "library");
    viewActions.closeSessionPanel(S, "fe", "files");
    expect(panelOf(ui(), "fe").active).toBe("activity");
  });

  it("openSessionPanel 重复不加；closeSessionPanel 逐级返回到「成员」", () => {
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

describe("常用面板布局按 Space 保存", () => {
  const active = (tab = COORD_TAB, space = S) => activePanelOf(ui(space), tab);
  const reload = () => { viewStore.reset(); viewActions.openSpace(S); };
  const visible = (space = S) => ui(space).layout.visible;
  beforeEach(() => viewActions.openSpace(S));

  it("关闭只改变当前 Space，其他 Space 的选中、访问记录和蓝点不受影响", () => {
    for (const space of ["other", S]) {
      viewActions.openSpace(space);
      viewActions.selectPanelTab(space, COORD_TAB, "board");
      viewActions.selectPanelTab(space, COORD_TAB, "activity");
      viewActions.markBoardChanged(space);
    }
    const other = ui("other");
    viewActions.closeSpacePanel(S, "activity");
    expect(active()).toBe("board");
    expect(active(COORD_TAB, "other")).toBe("activity");
    expect(ui().boardDot).toBe(false);
    expect(ui("other")).toBe(other);
    expect(other.boardDot).toBe(true);
  });

  it("重新打开已隐藏的默认面板时记住当前实际显示的面板", () => {
    viewActions.closeSpacePanel(S, "members");
    expect(active()).toBe("board");
    viewActions.openSpacePanel(S, COORD_TAB, "members");
    viewActions.closeSpacePanel(S, "members");
    expect(active()).toBe("board");
  });

  it("同一 Space 的所有成员共享显隐，重启后保留，不影响其他 Space", () => {
    viewActions.selectPanelTab(S, "fe", "stats");
    viewActions.closeSpacePanel(S, "stats");
    viewActions.closeSpacePanel(S, "members");
    expect(visible()).toEqual(["board", "library", "activity", "instructions"]);
    expect(active("fe")).toBe("board");
    expect(active(COORD_TAB, "spc_other")).toBe("members");
    viewActions.closeSpacePanel("spc_other", "library");
    reload();
    viewActions.openSpace("spc_other");
    expect(visible()).toEqual(["board", "library", "activity", "instructions"]);
    expect(visible("spc_other")).toEqual(["members", "board", "activity", "stats", "instructions"]);
  });

  it("恢复原位置；全部关掉没有当前面板；坏的存储值回到默认", () => {
    viewActions.closeSpacePanel(S, "members");
    viewActions.openSpacePanel(S, COORD_TAB, "members");
    expect(visible()).toEqual(SPACE_PANELS);
    expect(active()).toBe("members");
    for (const id of SPACE_PANELS) viewActions.closeSpacePanel(S, id);
    expect(active()).toBeNull();
    reload();
    expect(visible()).toEqual([]);
    localStorage.setItem(`actspace.space.panels.v3:${S}`, "{bad");
    reload();
    expect(visible()).toEqual(SPACE_PANELS);
  });

  it("v1 补回指令，手动关闭后记住；v2 保留用户排序与隐藏，忽略重复与未知项", () => {
    localStorage.setItem("actspace.space.panels.v1", JSON.stringify(["board", "members"]));
    reload();
    expect(visible()).toEqual(["board", "members", "instructions"]);
    viewActions.closeSpacePanel(S, "instructions");
    reload();
    expect(visible()).toEqual(["board", "members"]);
    localStorage.setItem("actspace.space.panels.v2", JSON.stringify(["library", "members", "gone", "members"]));
    viewActions.openSpace("second");
    expect(visible("second")).toEqual(["library", "members"]);
    viewActions.openSpacePanel("second", COORD_TAB, "board");
    expect(visible("second")).toEqual(["library", "board", "members"]);
    expect(visible()).toEqual(["board", "members"]);
  });

  it("排序只移动常用项，隐藏的保留原位，重新打开或重启都保持自定义排序", () => {
    viewActions.selectPanelTab(S, COORD_TAB, "library");
    viewActions.closeSpacePanel(S, "board");
    viewActions.reorderSpacePanel(S, "activity", "members");
    expect(active()).toBe("library");
    expect(visible()).toEqual(["activity", "members", "library", "stats", "instructions"]);
    const before = viewStore.getState();
    viewActions.reorderSpacePanel(S, "activity", "activity");
    viewActions.reorderSpacePanel(S, "board", "members");
    expect(viewStore.getState()).toBe(before);
    reload();
    viewActions.openSpacePanel(S, COORD_TAB, "board");
    expect(visible()).toEqual(["activity", "board", "members", "library", "stats", "instructions"]);
    viewActions.reorderSpacePanel(S, "members", "instructions");
    reload();
    expect(visible()).toEqual(["activity", "board", "library", "stats", "instructions", "members"]);
  });

  it("从名字菜单临时看指令，关闭返回动态，不改变常用项或其他成员", () => {
    viewActions.selectPanelTab(S, COORD_TAB, "activity");
    viewActions.closeSpacePanel(S, "instructions");
    viewActions.setPanelOpen(false);
    viewActions.showInstructions(S);
    expect(viewStore.getState().panelOpen).toBe(true);
    expect(visible()).not.toContain("instructions");
    expect(active()).toBe("instructions");
    expect(panelOf(ui(), "fe").temporary).toEqual([]);
    viewActions.closeSpacePanel(S, "instructions");
    expect(active()).toBe("activity");
    expect(panelOf(ui(), COORD_TAB).temporary).toEqual([]);
  });

  it("任务跳转只临时打开，重复跳转不重复，重启不保存。主动保留按原位恢复，其他成员不重复", () => {
    viewActions.closeSpacePanel(S, "board");
    const visit = () => viewActions.showOnBoard(S, { kind: "task", id: "T1" });
    visit();
    visit();
    expect(active()).toBe("board");
    expect(panelOf(ui(), COORD_TAB).temporary).toEqual(["board"]);
    expect(visible()).not.toContain("board");
    reload();
    expect(active()).toBe("members");
    expect(visible()).not.toContain("board");
    visit();
    viewActions.openTab(S, "fe");
    visit();
    viewActions.selectPanelTab(S, "fe", "activity");
    viewActions.keepSpacePanel(S, "board");
    expect(active("fe")).toBe("activity");
    expect(panelOf(ui(), COORD_TAB).temporary).toEqual([]);
    expect(panelOf(ui(), "fe").temporary).toEqual([]);
    expect(visible()).toEqual(SPACE_PANELS);
    reload();
    expect(visible()).toEqual(SPACE_PANELS);
  });

  it("临时查看隐藏的成员后关闭，常用面板全关时回到启动页", () => {
    for (const id of SPACE_PANELS) viewActions.closeSpacePanel(S, id);
    viewActions.selectPanelTab(S, COORD_TAB, "members");
    expect(active()).toBe("members");
    expect(visible()).toEqual([]);
    viewActions.closeSpacePanel(S, "members");
    expect(active()).toBeNull();
  });

  it("删除空间清理它的布局，保留其他空间", () => {
    viewActions.closeSpacePanel(S, "stats");
    viewActions.closeSpacePanel("other", "library");
    viewActions.forgetSpace(S);
    reload();
    viewActions.openSpace("other");
    expect(visible()).toEqual(SPACE_PANELS);
    expect(visible("other")).not.toContain("library");
  });
});

describe("成员状态定位只在当前标签生效", () => {
  it("切换成员或离开工作台后不再定位，也不清除会话消息高亮", () => {
    viewActions.openSpace(S);
    viewActions.highlightMessage(S, "m1");
    viewActions.showMemberGroup(S, COORD_TAB, "working");
    expect(viewStore.getState().memberJump?.status).toBe("working");
    viewActions.openTab(S, "fe");
    expect(viewStore.getState().memberJump).toBeUndefined();
    expect(ui().highlight).toMatchObject({ kind: "message", id: "m1" });
    viewActions.showMemberGroup(S, "fe", "idle");
    viewStore.leaveWorkbench();
    expect(viewStore.getState().memberJump).toBeUndefined();
  });
});

describe("看板：showOnBoard / markBoardChanged / selectPanelTab", () => {
  beforeEach(() => viewActions.openSpace(S));

  it("收起时选中看板保留蓝点，重新展开才清掉", () => {
    viewActions.setPanelOpen(false);
    viewActions.markBoardChanged(S);
    viewActions.selectPanelTab(S, COORD_TAB, "board");
    expect(ui().boardDot).toBe(true);
    viewActions.setPanelOpen(true);
    expect(ui().boardDot).toBe(false);
    viewActions.setPanelOpen(false);
    viewActions.markBoardChanged(S);
    viewActions.setPanelOpen(true);
    expect(ui().boardDot).toBe(false);
  });

  it("在后台成员或别的 Space 选看板不清蓝点，切回看到看板才清", () => {
    viewActions.markBoardChanged(S);
    viewActions.selectPanelTab(S, "fe", "board");
    expect(ui().boardDot).toBe(true);
    viewActions.openTab(S, "fe");
    expect(ui().boardDot).toBe(false);
    viewActions.openSpace("other");
    viewActions.markBoardChanged(S);
    expect(ui().boardDot).toBe(true);
    viewActions.openSpace(S);
    expect(ui().boardDot).toBe(false);
    viewActions.openSettings();
    viewActions.markBoardChanged(S);
    expect(ui().boardDot).toBe(true);
    viewActions.closeSettings();
    expect(ui().boardDot).toBe(false);
  });

  it("从浮层切到曾看过看板的成员时，不能把收起的看板标为已读", () => {
    viewActions.selectPanelTab(S, "fe", "board");
    viewActions.markBoardChanged(S);
    viewActions.openTab(S, "fe", { closePanel: true });
    expect(ui().boardDot).toBe(true);
    viewActions.setPanelOpen(true);
    expect(ui().boardDot).toBe(false);
  });

  it("有更新不会自动加回被隐藏的看板，临时查看时才清蓝点", () => {
    viewActions.closeSpacePanel(S, "board");
    viewActions.markBoardChanged(S);
    viewActions.setPanelOpen(false);
    viewActions.setPanelOpen(true);
    expect(ui().boardDot).toBe(true);
    expect(ui().layout.visible).not.toContain("board");
    viewActions.showOnBoard(S, { kind: "task", id: "t" });
    expect(ui().boardDot).toBe(false);
    expect(ui().layout.visible).not.toContain("board");
  });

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
