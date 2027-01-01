import { describe, expect, it } from "vitest";
import { createRightPanelStore, type RightPanelTab } from "../components/right-panel/RightPanelContext";

const image = (id: string): RightPanelTab => ({ id, kind: "image", title: id, src: "" });

describe("普通会话关闭面板", () => {
  it("重新打开已有面板也算访问，关闭后依次回到最近看过的面板", () => {
    const { getValue } = createRightPanelStore();
    const { openTab, setActiveTab, requestCloseTab } = getValue();
    for (const id of ["a", "b", "c"]) openTab(image(id));
    setActiveTab("a");
    openTab(image("c"));
    requestCloseTab("c");
    expect(getValue().activeTabId).toBe("a");
    requestCloseTab("a");
    expect(getValue().activeTabId).toBe("b");
    requestCloseTab("b");
    expect(getValue().activeTabId).toBeNull();
  });

  it("关闭非当前项不切换，回退时跳过已关闭和当前不可见的面板", () => {
    const { getValue } = createRightPanelStore();
    const { openTab, requestCloseTab } = getValue();
    openTab(image("first"));
    openTab({ id: "side", kind: "sideChat", title: "侧边对话", sessionId: "side", parentSessionId: "other" });
    openTab(image("second"));
    openTab(image("last"));
    requestCloseTab("second");
    expect(getValue().activeTabId).toBe("last");
    requestCloseTab("last", ["first", "last"]);
    expect(getValue().activeTabId).toBe("first");
    requestCloseTab("first", ["first"]);
    expect(getValue().activeTabId).toBeNull();
  });

  it("没有访问记录时优先选可见右邻，再选左邻", () => {
    const { getValue } = createRightPanelStore({ initialTabs: ["a", "hidden", "b", "c"].map(image) });
    getValue().requestCloseTab("a", ["a", "b", "c"]);
    expect(getValue().activeTabId).toBe("b");
    getValue().setActiveTab("c");
    getValue().requestCloseTab("c", ["b", "c"]);
    expect(getValue().activeTabId).toBe("b");
  });

  it("取消关闭保留文档草稿和访问顺序，确认后才回退", () => {
    const { getValue } = createRightPanelStore();
    const { openTab, setDocsDoc, requestCloseTab, clearDocsPendingLeave } = getValue();
    openTab(image("a"));
    openTab(image("b"));
    openTab(image("a"));
    openTab({ id: "docs", kind: "docs", title: "MD 文档" });
    setDocsDoc({ status: "ready", relativePath: "x.md", original: "x", draft: "y", size: 1, mtimeMs: 0, isStale: false, truncated: false });
    requestCloseTab("docs");
    expect(getValue().docsPendingLeave).not.toBeNull();
    clearDocsPendingLeave();
    expect(getValue().activeTabId).toBe("docs");
    expect(getValue().docsDoc?.draft).toBe("y");
    requestCloseTab("docs");
    getValue().docsPendingLeave?.run();
    expect(getValue().activeTabId).toBe("a");
    expect(getValue().docsDoc).toBeNull();
  });
});
