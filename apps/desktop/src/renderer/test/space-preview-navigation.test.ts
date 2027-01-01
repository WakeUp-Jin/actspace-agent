import { beforeEach, describe, expect, it } from "vitest";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { spaceRightPanel } from "../components/space/model/space-right-panel";
import { activePanelOf, selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";

const space = "preview-navigation";
const panel = () => spaceRightPanel(space, COORD_TAB).getValue();
const current = () => activePanelOf(selectSpaceUi(viewStore.getState(), space), COORD_TAB);
const image = { kind: "image" as const, id: "slow", title: "slow.png", src: "" };

beforeEach(() => {
  viewStore.reset();
  viewActions.openSpace(space);
});

describe("Space 文件读取期间的导航", () => {
  it.each([
    ["面板", () => { viewActions.selectPanelTab(space, COORD_TAB, "board"); viewActions.selectPanelTab(space, COORD_TAB, "members"); }],
    ["右栏", () => { viewActions.setPanelOpen(false); viewActions.setPanelOpen(true); }],
    ["成员", () => { viewActions.openTab(space, "agent"); viewActions.activateTab(space, COORD_TAB); }],
    ["Space", () => { viewActions.openSpace("other"); viewActions.openSpace(space); }],
    ["设置", () => { viewActions.openSettings(); viewActions.closeSettings(); }],
  ] as const)("切走再回到原来的%s，过期读取仍然失效", (_, navigate) => {
    const finish = panel().beginFileOpen(image.title, false)!;
    navigate();
    finish(image);
    expect(current()).toBe("members");
    expect(panel().tabs).toHaveLength(0);
  });

  it("主动再次点击当前面板时仍尊重这次选择", () => {
    viewActions.selectPanelTab(space, COORD_TAB, "board");
    const finish = panel().beginFileOpen(image.title, false)!;
    viewActions.selectPanelTab(space, COORD_TAB, "board");
    finish(image);
    expect(current()).toBe("board");
    expect(panel().tabs).toHaveLength(0);
  });

  it("选择已保留的预览后，后台保留的迟到文件不影响选中项和临时预览", () => {
    panel().openTab({ ...image, id: "kept" });
    panel().keepPreview("kept");
    panel().openTab({ ...image, id: "temporary" });
    const finish = panel().beginFileOpen("slow.txt", false)!;
    expect(panel().beginFileOpen("slow.txt", true)).toBeNull();
    panel().setActiveTab("kept");
    finish({ kind: "text", id: "slow", title: "slow.txt", content: "later" });
    expect(current()).toBe("preview:kept");
    expect(panel().temporaryPreviewId).toBe("temporary");
    expect(panel().tabs.map((tab) => tab.id)).toEqual(["kept", "temporary", "slow"]);
  });

  it("切到另一个 Space 后收起右栏，不被旧 Space 的预览重新打开", () => {
    const finish = panel().beginFileOpen(image.title, true)!;
    viewActions.openSpace("other");
    viewActions.setPanelOpen(false);
    finish(image);
    expect(viewStore.getState().panelOpen).toBe(false);
    expect(current()).toBe("members");
    expect(panel().tabs).toEqual([image]);
    expect(spaceRightPanel("other", COORD_TAB).getValue().tabs).toHaveLength(0);
  });

  it("原先收起时主动打开仍展开，后台成员和看板通知不会取消请求", () => {
    viewActions.setPanelOpen(false);
    const finish = panel().beginFileOpen(image.title, false)!;
    viewActions.ensureTabOpen(space, "agent");
    viewActions.markBoardChanged(space);
    finish(image);
    expect(current()).toBe("preview:slow");
    expect(viewStore.getState().panelOpen).toBe(true);
    expect(selectSpaceUi(viewStore.getState(), space).boardDot).toBe(true);
  });
});
