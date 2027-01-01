import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceDetail } from "@actspace/shared";
import { getDocument } from "../components/markdown-editor/core";
import type { SpaceModel } from "../components/space/model/space-store";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";
import { SpaceRightPanel } from "../components/space/SpaceRightPanel";
import { findEditorView, polyfillLayout, pressKey, typeSynced } from "./markdown-editor-helpers";
import { SPACE_ID, makeDetail, makeModel } from "./space-panel-fixtures";

const h = vi.hoisted(() => ({ model: null as unknown as SpaceModel, actions: { retry: vi.fn() }, update: vi.fn(), notify: vi.fn() }));
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => h.actions,
}));
vi.mock("../api/spaces", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/spaces")>()), updateSpace: h.update }));
vi.mock("../api/subscriptions", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/subscriptions")>()), listSubscriptionSources: vi.fn(async () => []) }));
vi.mock("../components/space/toast/space-toast", () => ({ notifySpace: h.notify }));

function withInstructions(instructions: string, state: "active" | "archived" = "active", oversize = false): SpaceModel {
  const detail = makeDetail([], state);
  return makeModel({ detail: { ...detail, space: { ...detail.space, instructions, ...(oversize ? { instructionsOversize: true } : {}) } } as SpaceDetail });
}

/** 打开右栏的「指令」，等懒加载的编辑器出来。 */
async function open() {
  const view = render(<SpaceRightPanel spaceId={SPACE_ID} />);
  act(() => viewActions.selectPanelTab(SPACE_ID, COORD_TAB, "instructions"));
  await waitFor(() => expect(document.querySelector(".cm-editor")).not.toBeNull());
  return { ...view, editor: findEditorView() };
}
const saveButton = () => screen.getByRole("button", { name: "保存" });
const unsavedDot = () => screen.queryByRole("img", { name: "有未保存的改动" });

beforeEach(() => {
  polyfillLayout();
  viewStore.reset();
  h.model = withInstructions("# 规矩\n\n- 用中文回复\n");
  h.update.mockReset();
  h.update.mockImplementation(async (_id: string, patch: { instructions: string }) => ({ ...h.model.detail!.space, instructions: patch.instructions }));
  h.notify.mockReset();
});
afterEach(() => cleanup());

describe("右栏「指令」", () => {
  it("默认是第六个标签；点开显示 AGENTS.md 的内容，没改时「保存」灰着", async () => {
    const user = userEvent.setup();
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    expect(screen.getAllByRole("tab").slice(0, 6).map((tab) => tab.textContent)).toEqual(["成员", "看板", "库", "动态", "统计", "指令"]);
    await user.click(screen.getByRole("tab", { name: "指令" }));
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).panels[COORD_TAB]?.active).toBe("instructions");
    await waitFor(() => expect(document.querySelector(".cm-editor")).not.toBeNull());
    expect(screen.getByText("AGENTS.md")).toBeInTheDocument();
    expect(getDocument(findEditorView())).toBe("# 规矩\n\n- 用中文回复\n");
    expect(saveButton()).toBeDisabled();
    expect(unsavedDot()).toBeNull();
    expect(screen.queryByRole("button", { name: "还原" })).toBeNull();
  });

  it("改了出现未保存圆点；点「保存」按原样写回（不裁空白），提示已保存", async () => {
    const user = userEvent.setup();
    const { editor } = await open();
    await typeSynced(editor, "- 交付物放 out/\n\n");
    expect(unsavedDot()).not.toBeNull();
    await user.click(saveButton());
    await waitFor(() => expect(h.update).toHaveBeenCalledWith(SPACE_ID, { instructions: "# 规矩\n\n- 用中文回复\n- 交付物放 out/\n\n" }));
    await waitFor(() => expect(unsavedDot()).toBeNull());
    expect(h.notify).toHaveBeenCalledWith("指令已保存");
    expect(saveButton()).toBeDisabled();
  });

  it("在编辑器里按 ⌘S 保存；没改动时按了不请求", async () => {
    const { editor } = await open();
    act(() => { pressKey(editor, { key: "s", ctrlKey: true }); });
    expect(h.update).not.toHaveBeenCalled();
    await typeSynced(editor, "补一句");
    act(() => { pressKey(editor, { key: "s", ctrlKey: true }); });
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    expect(h.update.mock.calls[0]![1]).toEqual({ instructions: "# 规矩\n\n- 用中文回复\n补一句" });
  });

  it("保存失败：写出后端的原因，草稿和圆点都留着", async () => {
    h.update.mockRejectedValueOnce(new Error("Space 指令不能超过 64 KB。"));
    const user = userEvent.setup();
    const { editor } = await open();
    await typeSynced(editor, "很长的一段");
    await user.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("Space 指令不能超过 64 KB。");
    expect(getDocument(editor)).toContain("很长的一段");
    expect(unsavedDot()).not.toBeNull();
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("没保存就切到别的标签，回来草稿还在；「还原」回到已保存的内容", async () => {
    const user = userEvent.setup();
    const { editor } = await open();
    await typeSynced(editor, "草稿");
    await user.click(screen.getByRole("tab", { name: "成员" }));
    expect(document.querySelector(".cm-editor")).toBeNull();
    await user.click(screen.getByRole("tab", { name: "指令" }));
    await waitFor(() => expect(document.querySelector(".cm-editor")).not.toBeNull());
    expect(getDocument(findEditorView())).toBe("# 规矩\n\n- 用中文回复\n草稿");
    expect(unsavedDot()).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "还原" }));
    expect(getDocument(findEditorView())).toBe("# 规矩\n\n- 用中文回复\n");
    expect(unsavedDot()).toBeNull();
    expect(h.update).not.toHaveBeenCalled();
  });

  it("协调 Agent 或别处改了指令：没在改就跟着变，不出提示", async () => {
    const { editor, rerender } = await open();
    h.model = withInstructions("协调 Agent 写的");
    rerender(<SpaceRightPanel spaceId={SPACE_ID} />);
    await waitFor(() => expect(getDocument(editor)).toBe("协调 Agent 写的"));
    expect(unsavedDot()).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("正在改时指令被更新：草稿留着并提示；「载入最新」换成新内容", async () => {
    const user = userEvent.setup();
    const { editor, rerender } = await open();
    await typeSynced(editor, "我接着写");
    expect(screen.queryByRole("status")).toBeNull();
    h.model = withInstructions("协调 Agent 写的");
    rerender(<SpaceRightPanel spaceId={SPACE_ID} />);
    expect(await screen.findByRole("status")).toHaveTextContent("指令已被更新，你的改动还没保存。");
    expect(getDocument(editor)).toBe("# 规矩\n\n- 用中文回复\n我接着写");
    expect(unsavedDot()).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "载入最新" }));
    expect(getDocument(findEditorView())).toBe("协调 Agent 写的");
    expect(screen.queryByRole("status")).toBeNull();
    expect(unsavedDot()).toBeNull();
    expect(h.update).not.toHaveBeenCalled();
  });

  it("「保留我的」收起提示，草稿不动；之后保存用草稿替换新内容", async () => {
    const user = userEvent.setup();
    const { editor, rerender } = await open();
    await typeSynced(editor, "我接着写");
    h.model = withInstructions("协调 Agent 写的");
    rerender(<SpaceRightPanel spaceId={SPACE_ID} />);
    await user.click(await screen.findByRole("button", { name: "保留我的" }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(getDocument(editor)).toBe("# 规矩\n\n- 用中文回复\n我接着写");
    expect(unsavedDot()).not.toBeNull();
    await user.click(saveButton());
    await waitFor(() => expect(h.update).toHaveBeenCalledWith(SPACE_ID, { instructions: "# 规矩\n\n- 用中文回复\n我接着写" }));
    await waitFor(() => expect(unsavedDot()).toBeNull());
  });

  it("保存时文件已经被改过：后端拒绝并送来新内容，只出一条提示，不再重复红字", async () => {
    const user = userEvent.setup();
    const { editor, rerender } = await open();
    await typeSynced(editor, "我接着写");
    h.update.mockImplementationOnce(async () => {
      // 后端先把新内容推给界面，再拒绝这次保存。
      h.model = withInstructions("协调 Agent 写的");
      rerender(<SpaceRightPanel spaceId={SPACE_ID} />);
      throw Object.assign(new Error("指令刚被改过，还没保存。请看过新内容后再保存。"), { code: "CONFLICT" });
    });
    await user.click(saveButton());
    expect(await screen.findByRole("status")).toHaveTextContent("指令已被更新，你的改动还没保存。");
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(getDocument(editor)).toContain("我接着写");
    expect(h.notify).not.toHaveBeenCalled();
    // 选了「保留我的」再保存，这次写得进去。
    await user.click(screen.getByRole("button", { name: "保留我的" }));
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(saveButton());
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(h.notify).toHaveBeenCalledWith("指令已保存"));
  });

  it("带着草稿切走，回来时指令已被更新：照样提示", async () => {
    const user = userEvent.setup();
    const { editor } = await open();
    await typeSynced(editor, "草稿");
    await user.click(screen.getByRole("tab", { name: "成员" }));
    h.model = withInstructions("协调 Agent 写的");
    await user.click(screen.getByRole("tab", { name: "指令" }));
    await waitFor(() => expect(document.querySelector(".cm-editor")).not.toBeNull());
    expect(getDocument(findEditorView())).toBe("# 规矩\n\n- 用中文回复\n草稿");
    expect(screen.getByRole("status")).toHaveTextContent("指令已被更新，你的改动还没保存。");
  });

  it("文件超过 64 KB：只读，说明只有显示的部分生效，没有「保存」", async () => {
    h.model = withInstructions("开头能放下的部分\n", "active", true);
    const { editor, rerender } = await open();
    expect(screen.getByRole("status")).toHaveTextContent("文件超过 64 KB，只有这里显示的部分生效。请让协调 Agent 精简，或直接改文件。");
    expect(editor.state.readOnly).toBe(true);
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
    // 文件删短以后恢复能改。
    h.model = withInstructions("删短了\n");
    rerender(<SpaceRightPanel spaceId={SPACE_ID} />);
    await waitFor(() => expect(getDocument(findEditorView())).toBe("删短了\n"));
    expect(screen.queryByRole("status")).toBeNull();
    expect(saveButton()).toBeDisabled();
    expect(findEditorView().state.readOnly).toBe(false);
  });

  it("已归档：只读，没有「保存」；没写过指令时显示「暂无指令」", async () => {
    h.model = withInstructions("归档前的规矩", "archived");
    const { editor, unmount } = await open();
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
    expect(editor.state.readOnly).toBe(true);
    unmount();
    viewStore.reset();
    h.model = withInstructions("", "archived");
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    act(() => viewActions.selectPanelTab(SPACE_ID, COORD_TAB, "instructions"));
    expect(screen.getByText("暂无指令")).toBeInTheDocument();
    expect(document.querySelector(".cm-editor")).toBeNull();
  });

  it("还没写指令：编辑器是空的，带一句占位提示", async () => {
    h.model = withInstructions("");
    const { editor } = await open();
    expect(getDocument(editor)).toBe("");
    expect(editor.dom.querySelector(".cm-placeholder")?.textContent).toBe("所有成员都要遵守的规矩。在对话里让协调 Agent 记下来，或直接在这里写");
  });
});

describe("隐藏「指令」标签", () => {
  it("隐藏时保留没保存的草稿，从名字菜单临时打开回来接着改", async () => {
    const user = userEvent.setup();
    const { editor } = await open();
    await typeSynced(editor, "草稿");
    await user.click(screen.getByRole("button", { name: "隐藏 指令" }));
    expect(screen.queryByRole("tab", { name: "指令" })).toBeNull();
    act(() => viewActions.showInstructions(SPACE_ID));
    expect(screen.getByRole("tab", { name: "指令" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "关闭 指令" })).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector(".cm-editor")).not.toBeNull());
    expect(getDocument(findEditorView())).toBe("# 规矩\n\n- 用中文回复\n草稿");
    expect(unsavedDot()).not.toBeNull();
  });
});

describe("名字菜单的「指令」", () => {
  it("展开右栏并把当前标签的右栏切到「指令」", () => {
    viewActions.openSpace(SPACE_ID, "fe");
    viewActions.setPanelOpen(false);
    viewActions.openSettings("basic");
    viewActions.showInstructions(SPACE_ID);
    const state = viewStore.getState();
    expect(state.panelOpen).toBe(true);
    expect(state.screen).toBe("chat");
    expect(selectSpaceUi(state, SPACE_ID).panels.fe?.active).toBe("instructions");
    expect(selectSpaceUi(state, SPACE_ID).panels[COORD_TAB]).toBeUndefined();
  });
});
