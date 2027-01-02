import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { validateRunReferences } from "@actspace/shared/composer-reference-validation";
import type { SubmitTaskInput } from "@actspace/shared/runtime-v2";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { COORD_TAB, tabInfo } from "../components/space/model/space-selectors";
import { resetSpaceStores } from "../components/space/model/space-store-registry";
import { viewActions, viewStore } from "../components/space/model/view-store";
import { TooltipProvider } from "../components/ui/Tooltip";
import { MOCK_REMOTE_IDS, MOCK_SPACE_IDS } from "../mock/space-fixture";
import { flowWriter } from "../mock/space-flow-fixture";
import { requireSession, sessionProjection } from "../mock/mock-db";
import * as localStores from "../session/session-local-store";
import { returnMessageToInput } from "../session/return-to-input";
import { clearSelection, makeAnnotation, selectText, stubRangeRects } from "./fixtures/response-annotation-helpers";
import { setupBridge } from "./helpers/bridge";

let restoreRects: () => void;
beforeEach(() => { restoreRects = stubRangeRects(); });
afterEach(() => {
  clearSelection();
  restoreRects();
  cleanup();
  resetSpaceStores();
  viewStore.reset();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openSpace(streaming: boolean) {
  const submit = vi.fn((_input: SubmitTaskInput) => new Promise<never>(() => {}));
  const { bridge, db, emit } = setupBridge({ "tasks.submit": submit, "dialogs.getPathForFile": file => `/tmp/${file.name}` }, "space");
  const space = await bridge.spaces.get(MOCK_SPACE_IDS.site);
  if (!space.ok || !space.value) throw new Error("缺少 Space");
  const sessionId = tabInfo(space.value, COORD_TAB)?.sessionId;
  if (!sessionId) throw new Error("缺少协调会话");
  const session = requireSession(db, sessionId);
  const first = flowWriter(db, session);
  first.user(10, "进度怎样？");
  first.say(9, "已经准备好了。继续核对。");
  const second = flowWriter(db, session);
  second.user(7, "汇报一下。");
  second.report(6, "已确认第一批。\n\n还要检查第二批。");
  render(<TooltipProvider><App /></TooltipProvider>);
  await userEvent.click(await screen.findByText("官网活动页"));
  const input = await screen.findByPlaceholderText(/说一件事/, {}, { timeout: 10_000 });
  await screen.findByText(/已经准备好了/);
  if (streaming) {
    act(() => emit("agentStream", { type: "agent_run_started", sessionId, agentRunId: "another-run" }));
    await screen.findByRole("button", { name: "停止 Agent" });
  }
  async function validateSubmission() {
    const projection = sessionProjection(session);
    const result = await validateRunReferences({
      inspectSession: async () => projection.snapshot,
      readSessionProjection: async () => projection,
      resolveFile: vi.fn(),
    }, submit.mock.calls[0][0]);
    expect(result.ok).toBe(true);
  }
  return { input, submit, sessionId, validateSubmission, bridge };
}

async function selectReply(text: string, end = text) {
  const paragraph = await screen.findByText(new RegExp(text), { selector: "[data-annotation-root] p" });
  const reply = paragraph.closest("[data-assistant-message-id]")!;
  await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  (document.activeElement as HTMLElement)?.blur();
  selectText(reply, text, end);
  return reply.getAttribute("data-assistant-message-id");
}

async function addAnnotation(input: HTMLElement) {
  const assistantMessageId = await selectReply("准备好了");
  await userEvent.click(await screen.findByRole("menuitem", { name: "添加到对话" }));
  const comment = await screen.findByPlaceholderText("添加评论（可选）…");
  expect(comment).toHaveFocus();
  fireEvent.change(comment, { target: { value: "请再确认" } });
  fireEvent.keyDown(comment, { key: "Enter" });
  await waitFor(() => expect(input).toHaveFocus());
  expect(screen.getByRole("button", { name: "1 条批注" })).toBeVisible();
  expect(await screen.findByLabelText("批注 1，编辑评论")).toBeInTheDocument();
  return assistantMessageId;
}

it.each([false, true])("Space 选中已完成回复，批注与原草稿一起提交，运行中 %s", async (streaming) => {
  const { input, sessionId, submit, validateSubmission } = await openSpace(streaming);
  fireEvent.change(input, { target: { value: "保留草稿" } });
  const assistantMessageId = await addAnnotation(input);
  expect(input).toHaveValue("保留草稿");
  expect(submit).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  await validateSubmission();
  expect(submit.mock.calls[0][0]).toMatchObject({ sessionId, userInput: "保留草稿", responseAnnotations: [{ assistantMessageId, selectedText: "准备好了", comment: "请再确认" }] });
});

it("工具汇报以多行文本追加，不能冒充助手来源，保留已有批注", async () => {
  const { input, submit, validateSubmission } = await openSpace(false);
  fireEvent.change(input, { target: { value: "原文" } });
  const assistantMessageId = await addAnnotation(input);
  fireEvent.drop(screen.getByLabelText("消息输入面板"), {
    dataTransfer: { files: [new File(["text"], "note.txt", { type: "text/plain" })], types: ["Files"] },
  });
  expect(await screen.findByText("note.txt")).toBeVisible();
  await selectReply("确认第一批", "检查第二批");
  await userEvent.click(await screen.findByRole("menuitem", { name: "引用为文本" }));
  await waitFor(() => expect(input).toHaveFocus());
  const text = "原文\n\n> 确认第一批。\n> 还要检查第二批";
  expect(input).toHaveValue(`${text}\n\n`);
  expect(submit).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  await validateSubmission();
  expect(submit.mock.calls[0][0]).toMatchObject({ userInput: text, attachments: [expect.objectContaining({ name: "note.txt" })], responseAnnotations: [{ assistantMessageId, selectedText: "准备好了" }] });
});

it("成员之间不共用批注和正文，切回后仍能看到原文标记", async () => {
  const { emit, bridge } = setupBridge({}, "space");
  render(<TooltipProvider><App /></TooltipProvider>);
  await userEvent.click(await screen.findByText("结算页改版"));
  const spaceId = MOCK_SPACE_IDS.checkout;
  await screen.findByPlaceholderText(/对协调 Agent 说/, {}, { timeout: 10_000 });
  act(() => viewActions.openTab(spaceId, "agt_doc"));
  const input = await screen.findByPlaceholderText(/直接对文档整理说/);
  fireEvent.change(input, { target: { value: "文档草稿" } });
  await selectReply("迁移说明写好了");
  await userEvent.click(await screen.findByRole("menuitem", { name: "添加到对话" }));
  fireEvent.keyDown(await screen.findByPlaceholderText("添加评论（可选）…"), { key: "Enter" });
  await waitFor(() => expect(input).toHaveFocus());
  act(() => viewActions.openTab(spaceId, "agt_te"));
  const other = await screen.findByPlaceholderText(/直接对测试 Agent说/);
  expect(other).toHaveValue("");
  expect(screen.queryByLabelText("批注 1，编辑评论")).toBeNull();
  expect(screen.queryByRole("button", { name: "1 条批注" })).toBeNull();
  fireEvent.change(other, { target: { value: "测试草稿" } });
  act(() => viewActions.openTab(spaceId, "agt_doc"));
  expect(await screen.findByPlaceholderText(/直接对文档整理说/)).toHaveValue("文档草稿");
  expect(await screen.findByRole("button", { name: "1 条批注" })).toBeVisible();
  expect(await screen.findByLabelText("批注 1，编辑评论")).toBeInTheDocument();
  const space = await bridge.spaces.get(spaceId);
  if (!space.ok || !space.value) throw new Error("缺少 Space");
  const sessionId = tabInfo(space.value, "agt_doc")!.sessionId!;
  act(() => emit("agentStream", { type: "agent_run_started", sessionId, agentRunId: "doc-run" }));
  expect(await screen.findByPlaceholderText(/直接对文档整理说/)).toBeDisabled();
  await selectReply("迁移说明写好了");
  await act(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  expect(screen.queryByRole("menu", { name: "回复选区操作" })).toBeNull();
  expect(screen.getByRole("button", { name: "1 条批注" })).toBeVisible();
});

it("已归档的 Space 关闭选区操作，保留浏览器原生选区", async () => {
  const { bridge } = await openSpace(false);
  await selectReply("准备好了");
  expect(await screen.findByRole("menuitem", { name: "添加到对话" })).toBeVisible();
  await act(async () => { await bridge.spaces.archive(MOCK_SPACE_IDS.site); });
  await screen.findByText(/这个 Space 已归档，工作记录只读/);
  expect(screen.queryByRole("menuitem", { name: "添加到对话" })).toBeNull();
  await selectReply("确认第一批");
  await act(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  expect(document.getSelection()?.toString()).toBe("确认第一批");
  expect(screen.queryByRole("menuitem", { name: "引用为文本" })).toBeNull();
});

it("服务器成员只能引用为文本，走原来的成员发送入口", async () => {
  const send = vi.fn(async () => ({ ok: true }));
  const submit = vi.fn();
  setupBridge({ "spaces.sendMember": send, "tasks.submit": submit }, "space");
  render(<TooltipProvider><App /></TooltipProvider>);
  // 先明确选一个本机运行目标，避免手模式的 EV 作为主栏默认目标禁止发送。
  await userEvent.click(await screen.findByText("周报草稿"));
  await screen.findByText(/好，先说结论/);
  await userEvent.click(await screen.findByText("发布验收", { selector: "[aria-label=Space] *" }));
  await screen.findByPlaceholderText(/对协调 Agent 说/, {}, { timeout: 10_000 });
  act(() => viewActions.openTab(MOCK_SPACE_IDS.release, MOCK_REMOTE_IDS.ev2));
  const input = await screen.findByPlaceholderText(/直接对EV2说/);
  await selectReply("验收脚本跑完了");
  await userEvent.click(await screen.findByRole("menuitem", { name: "引用为文本" }));
  expect(screen.queryByRole("button", { name: "1 条批注" })).toBeNull();
  await waitFor(() => expect(input).toHaveFocus());
  expect(input).toHaveValue("> 验收脚本跑完了\n\n");
  expect(send).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input: "> 验收脚本跑完了", agentId: MOCK_REMOTE_IDS.ev2 })));
  expect(submit).not.toHaveBeenCalled();
});

it("同会话回填合并已有草稿、圆点和高亮，清空后不残留评论", async () => {
  const store = localStores.createSessionLocalStore();
  vi.spyOn(localStores, "createSessionLocalStore").mockReturnValue(store);
  const highlights = new Map<string, Range[]>();
  vi.stubGlobal("CSS", Object.assign(Object.create(globalThis.CSS ?? null), { highlights }));
  vi.stubGlobal("Highlight", class extends Array<Range> {});
  const { input, sessionId, submit } = await openSpace(false);
  fireEvent.change(input, { target: { value: "新草稿" } });
  const assistantMessageId = (await addAnnotation(input))!;
  const restored = makeAnnotation({ assistantMessageId, selectedText: "继续核对", startOffset: 7, endOffset: 11, prefixContext: "已经准备好了。", suffixContext: "。", comment: "原评论" });
  act(() => returnMessageToInput(store, sessionId, { text: "旧提问", options: { responseAnnotations: [restored] } }));
  expect(input).toHaveValue("旧提问\n\n新草稿");
  expect(await screen.findByRole("button", { name: "2 条批注" })).toBeVisible();
  expect(await screen.findByLabelText("批注 2，编辑评论")).toBeInTheDocument();
  expect(Array.from(highlights.get("act-annotation") ?? [], range => range.toString())).toEqual(["继续核对", "准备好了"]);
  await userEvent.click(screen.getByLabelText("批注 1，编辑评论"));
  expect(await screen.findByPlaceholderText("添加评论（可选）…")).toHaveValue("原评论");
  act(() => store.update(sessionId, state => ({ ...state, draft: { id: 42, sessionId, text: "另一个草稿", responseAnnotations: [] } })));
  await waitFor(() => expect(screen.queryByPlaceholderText("添加评论（可选）…")).toBeNull());
  expect(input).toHaveValue("另一个草稿");
  expect(screen.queryByLabelText(/批注 \d，编辑评论/)).toBeNull();
  expect(document.querySelector(".composer-annotations")).toBeNull();
  expect(highlights.size).toBe(0);
  expect(store.get(sessionId).annotationDraft).toBeUndefined();
  expect(submit).not.toHaveBeenCalled();
});

it("服务器输入目标不可用时，不给可点击的引用入口", async () => {
  setupBridge({}, "space");
  render(<TooltipProvider><App /></TooltipProvider>);
  await userEvent.click(await screen.findByText("发布验收", { selector: "[aria-label=Space] *" }));
  await screen.findByPlaceholderText(/对协调 Agent 说/, {}, { timeout: 10_000 });
  act(() => viewActions.openTab(MOCK_SPACE_IDS.release, MOCK_REMOTE_IDS.ev2));
  await screen.findByRole("button", { name: /暂不接受新任务/ });
  await selectReply("验收脚本跑完了");
  await act(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  expect(screen.queryByRole("menu", { name: "回复选区操作" })).toBeNull();
});
