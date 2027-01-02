import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RuntimeJsonValue, SubmitTaskInput, TaskSnapshot } from "@actspace/shared/runtime-v2";
import { afterEach, expect, it, vi } from "vitest";
import { BUILTIN_ENGINE_AGENT_IDS, COMPOSER_REFERENCE_LIMITS, validateResponseAnnotations } from "@actspace/shared";
import { encodeSessionLocator } from "@actspace/shared/session-locator";
import { validateRunReferences } from "@actspace/shared/composer-reference-validation";
import * as sessionLocal from "../session/session-local-store";
import { createTaskQueueStore } from "../session/task-queue";
import { tabInfo } from "../components/space/model/space-selectors";
import { useRestoreSpacePrompt } from "../components/space/session/use-restore-space-prompt";
import { ResponseAnnotationPill } from "../components/composer/ResponseAnnotationPill";
import { App } from "../App";
import { resetSpaceStores } from "../components/space/model/space-store-registry";
import { viewStore } from "../components/space/model/view-store";
import { TooltipProvider } from "../components/ui/Tooltip";
import { emptyTaskSnapshot, sessionProjection } from "../mock/mock-db";
import { MOCK_SPACE_IDS } from "../mock/space-fixture";
import { makeAnnotation } from "./fixtures/response-annotation-helpers";
import { setupBridge } from "./helpers/bridge";

afterEach(() => { cleanup(); resetSpaceStores(); viewStore.reset(); localStorage.clear(); });

const preview = { dataUrl: "data:image/png;base64,YQ==", name: "截图.png", relativePath: "img", size: 1 };
const restore = () => screen.getByRole("button", { name: "放回输入框" });

async function openPrompt({ scenario = "", stopped = true, running = false, image = true, legacy = false, historicalComment = "", read = async () => preview } = {}) {
  const submit = vi.fn(async (_input: SubmitTaskInput) => ({ status: "submission-failed", acknowledgement: "rejected", message: "测试提交" }));
  const command = vi.fn();
  const { bridge, db } = setupBridge({ "dialogs.importComposerImage": async () => ({ ok: true, attachment: { kind: "image", id: "new", name: "新图.png", path: "/tmp/new.png", previewUrl: preview.dataUrl } }), "tasks.submit": submit, "tasks.command": async request => {
    if (request.op !== "snapshot" && request.op !== "configure") command(request);
    return { snapshot: db.tasks.get(request.sessionId) ?? emptyTaskSnapshot(request.sessionId) };
  }, "sessions.readArtifact": read }, "space");
  const space = await bridge.spaces.get(stopped ? MOCK_SPACE_IDS.checkout : MOCK_SPACE_IDS.site);
  if (!space.ok || !space.value) throw new Error("缺少 Space");
  const sessionId = space.value.space.coordinator.sessionId;
  const session = db.sessions.get(sessionId)!;
  const base = { createdAt: new Date().toISOString(), agentRunId: "run-a" };
  const prepared: RuntimeJsonValue[] = [{ type: "text", text: "原始提问" }];
  const annotation = makeAnnotation(historicalComment ? { comment: historicalComment } : {});
  if (historicalComment) prepared.push({ type: "response-excerpt", ...annotation });
  if (image) prepared.push({ type: "artifact", label: "截图.png", artifact: { artifactId: "img", mediaType: "image/png" } });
  if (scenario === "同名图片") prepared.push({ type: "artifact", label: "截图.png", artifact: { artifactId: "img2", mediaType: "image/png" } });
  session.messages.splice(0, session.messages.length, { ...base, id: "u", role: "user", content: "原始提问", contentBlocks: prepared });
  if (historicalComment) session.messages.unshift({ ...base, agentRunId: "previous", id: "source", role: "assistant", content: "第一段内容\n第二段的正文" });
  const supplement = scenario === "引导" || scenario === "相似引导" || scenario === "字面附件";
  const text = scenario === "相似引导" ? "原始提问" : scenario === "字面附件" ? "Attached file: demo.txt (abc)" : "后续引导";
  const note = makeAnnotation({ annotationId: "second", comment: "第二条的批注" });
  const blocks: RuntimeJsonValue[] = [{ type: "text", text }, { type: "response-excerpt", ...note },
    { type: "artifact", label: "截图.png", artifact: { artifactId: "second-img", mediaType: "image/png" } }];
  if (supplement) session.messages.push({ ...base, id: "second", role: "user", content: text, contentBlocks: blocks });
  if (stopped) session.messages.push({ ...base, id: "end", role: "tool", content: "", events: [{ type: "turn/end", data: { reason: "aborted" } }] });
  if (!legacy) db.tasks.set(sessionId, { sessionId, revision: 5, paused: stopped, queue: [], tasks: [
    { taskId: "u", submissionId: "orig", acceptedSeq: 1, state: "completed", targetRunId: null, runId: "run-a", continuationOf: null,
      content: { kind: "composer-task", original: { userInput: "原始提问", responseAnnotations: [annotation] }, prepared } },
    ...(supplement ? [{ taskId: "second", submissionId: "supp", acceptedSeq: 2, state: "completed", targetRunId: "run-a", runId: "run-a", continuationOf: null,
      content: { kind: "composer-task", original: { userInput: text, responseAnnotations: [note] }, prepared: blocks } }] : []),
  ], runs: running ? [{ runId: "run-next", taskId: "later", configuration: {}, harness: { harnessId: "main", generationId: "g", revision: 1 }, state: "running", result: null }] : [] } as unknown as TaskSnapshot);
  render(<TooltipProvider><App /></TooltipProvider>);
  await userEvent.click(await screen.findByText(stopped ? "结算页改版" : "官网活动页"));
  const input = await screen.findByPlaceholderText(stopped ? /对协调 Agent 说/ : /说一件事/);
  const prompt = scenario === "相似引导" ? (await screen.findAllByText(/原始提问/))[0]! : await screen.findByText(/原始提问/);
  if (stopped) {
    expect(await screen.findByText("已停止")).toBeVisible();
    expect(space.value.members.some(member => member.status === "working")).toBe(true);
  }
  if (running) await screen.findByRole("button", { name: "停止 Agent" });
  return { sessionId, input, prompt, submit, command, session, text };
}

it("已停止且成员还在运行：拖选保留原文，键盘放回原文、图片和批注，只由用户决定是否新发", async () => {
  const { input, prompt, submit, command, sessionId } = await openPrompt();
  const range = document.createRange();
  range.selectNodeContents(prompt);
  window.getSelection()?.addRange(range);
  fireEvent.click(prompt);
  expect(input).toHaveValue("");
  window.getSelection()?.removeAllRanges();
  restore().focus();
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(input).toHaveFocus());
  expect(input).toHaveValue("原始提问");
  expect(screen.getByRole("button", { name: "移除 截图.png" })).toBeInTheDocument();
  expect(screen.getByText("1 条批注")).toBeInTheDocument();
  expect(prompt).toBeInTheDocument();
  expect(submit).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "修改后的提问" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  const sent = submit.mock.calls[0]![0];
  expect(sent).toMatchObject({ sessionId, userInput: "修改后的提问", attachments: [{ artifactId: "img" }], responseAnnotations: [makeAnnotation()] });
  expect(sent.rewind).toBeUndefined();
  expect(command).not.toHaveBeenCalled();
  await screen.findByText("测试提交");
});

it.each([false, true])("协调者运行中=%s 时保留原草稿和新输入，不触碰队列", async running => {
  const { input, submit, command } = await openPrompt({ stopped: false, running, image: false });
  fireEvent.change(input, { target: { value: "已有草稿" } });
  await userEvent.click(restore());
  await waitFor(() => expect(input).toHaveValue("原始提问\n\n已有草稿"));
  expect(submit).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
});

it("图片不可用时明确提醒，保留读取期间输入的文字", async () => {
  const pending = Promise.withResolvers<typeof preview>();
  const { input } = await openPrompt({ read: () => pending.promise });
  await userEvent.click(restore());
  fireEvent.change(input, { target: { value: "刚写的" } });
  await act(async () => pending.reject(new Error("not found")));
  expect(await screen.findByText(/附件.*无法|无法.*附件/)).toBeVisible();
  expect(input).toHaveValue("原始提问\n\n刚写的");
  expect(screen.queryByRole("button", { name: "移除 截图.png" })).toBeNull();
});

it("读取图片途中切换 Space，旧回调不改新会话", async () => {
  const pending = Promise.withResolvers<typeof preview>();
  await openPrompt({ read: () => pending.promise });
  await userEvent.click(restore());
  await userEvent.click(await screen.findByTitle("展开侧栏"));
  await userEvent.click(await screen.findByText("官网活动页"));
  const other = await screen.findByPlaceholderText(/说一件事/);
  await userEvent.type(other, "other");
  await act(async () => pending.resolve(preview));
  expect(other).toHaveValue("other");
  expect(screen.queryByRole("button", { name: "移除 截图.png" })).toBeNull();
});

it("旧消息没有任务快照，恢复图片但不把投影生成的文件名混进正文", async () => {
  const { input } = await openPrompt({ legacy: true });
  await userEvent.click(restore());
  expect(await screen.findByRole("button", { name: "移除 截图.png" })).toBeVisible();
  expect(input).toHaveValue("原始提问");
});

it("没有原文定位上下文时保留草稿批注和清空入口，不展示失效的单条编辑和删除", async () => {
  const clear = vi.fn();
  render(<TooltipProvider><ResponseAnnotationPill annotations={[makeAnnotation()]} variant="draft" onClear={clear} /></TooltipProvider>);
  await userEvent.click(screen.getByText("1 条批注"));
  expect(await screen.findByText("第二段")).toBeVisible();
  expect(screen.queryByRole("button", { name: /编辑第|删除第/ })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "清空全部批注" }));
  expect(clear).toHaveBeenCalledOnce();
});

it("限制归档、运行中的成员、远端和外部引擎，协调者运行仍可取回；读取时合并最新附件与批注", async () => {
  const pending = Promise.withResolvers<typeof preview>();
  const { bridge } = setupBridge({ "sessions.readArtifact": () => pending.promise }, "space");
  const space = await bridge.spaces.get(MOCK_SPACE_IDS.checkout);
  if (!space.ok || !space.value) throw new Error("缺少 Space");
  const member = tabInfo(space.value, "agt_fe")!;
  const sessionId = member.sessionId!;
  const localStore = sessionLocal.createSessionLocalStore();
  const queue = { tasks: createTaskQueueStore(), refresh: vi.fn(), command: vi.fn(), onCommandFailed: vi.fn() };
  // 窗口已被淘汰，但快照里还有同轮首问。不能用这条任务覆盖点中的提问。
  queue.tasks.accept({ ...emptyTaskSnapshot(sessionId), tasks: [{ taskId: "first", submissionId: "first", acceptedSeq: 1,
    state: "completed", targetRunId: null, runId: "r", continuationOf: null,
    content: { kind: "composer-task", original: { userInput: "错误的首问" }, prepared: [] } }] } as unknown as TaskSnapshot);
  const initialProps = { info: member, archived: false, streaming: false };
  const { result, rerender } = renderHook(({ info, archived, streaming }) => useRestoreSpacePrompt({ localStore, sessionStore: { peek: () => null }, queue }, info, archived, streaming), { initialProps });
  expect(result.current).toBeDefined();
  for (const props of [
    { archived: true }, { streaming: true },
    { info: { ...member, sessionId: encodeSessionLocator({ hostId: "remote", sessionId }) } },
    { info: { ...member, agentId: BUILTIN_ENGINE_AGENT_IDS.codex } },
  ]) {
    rerender({ ...initialProps, ...props });
    expect(result.current).toBeUndefined();
  }
  rerender(initialProps);
  const prompt = { kind: "user" as const, id: "u", runId: "r", sourceSeq: 3, content: "历史", createdAt: new Date().toISOString(),
    attachments: [{ id: "img", name: "截图.png", path: "img", kind: "image" as const }, { id: "doc", name: "会议.txt", path: "doc", kind: "file" as const }],
    responseAnnotations: [makeAnnotation()] };
  let promise!: Promise<void>;
  act(() => { promise = result.current!.restore(prompt); });
  expect(result.current?.loadingId).toBe("u");
  localStore.update(sessionId, state => ({ ...state, composerText: "草稿", attachments: [{ id: "new", kind: "file", name: "notes.md" }], annotationDraft: [makeAnnotation({ annotationId: "later", assistantMessageId: "v2-2" })] }));
  await act(async () => { pending.resolve(preview); await promise; });
  expect(localStore.get(sessionId)).toMatchObject({
    composerText: "历史\n\n草稿", attachments: [{ artifactId: "img", previewUrl: preview.dataUrl }, { artifactId: "doc" }, { id: "new" }],
    annotationDraft: [{ annotationId: "ann_fixture_1" }, { annotationId: "later" }],
  });
  expect(queue.command).not.toHaveBeenCalled();
});

// 在独立的 Space 回填测试中直接写入选区组件保存的草稿，提交仍走 App 的真实发送路径。
it.each([
  { action: "同一选段已存在无评论的新批注", current: makeAnnotation({ annotationId: "later" }) },
  { action: "先批注同一选段", current: makeAnnotation({ annotationId: "later", comment: "新评论" }) },
  { action: "读图期间批注同一选段", during: true, current: makeAnnotation({ annotationId: "later", comment: "新评论" }) },
  { action: "改写评论后再次回填", repeat: true, current: makeAnnotation({ comment: "新评论" }) },
  { action: "清空评论后再次回填", repeat: true, current: makeAnnotation() },
  { action: "同一 ID 移到另一选段", current: makeAnnotation({ selectedText: "第一段", startOffset: 0, endOffset: 3, prefixContext: "", suffixContext: "内容", comment: "新评论" }) },
])("$action，草稿与提交校验只保留当前批注", async ({ current, during, repeat }) => {
  const store = sessionLocal.createSessionLocalStore();
  const factory = vi.spyOn(sessionLocal, "createSessionLocalStore").mockReturnValue(store);
  const pending = Promise.withResolvers<typeof preview>();
  const read = vi.fn(() => during ? pending.promise : Promise.resolve(preview));
  const { sessionId, input, session, submit, command } = await openPrompt({ historicalComment: "历史评论", read }).finally(() => factory.mockRestore());
  if (repeat || during) {
    await userEvent.click(restore());
    await waitFor(() => expect(read).toHaveBeenCalled());
    if (repeat) await waitFor(() => expect(store.get(sessionId).annotationDraft?.[0]?.comment).toBe("历史评论"));
  }
  act(() => store.update(sessionId, state => ({ ...state, annotationDraft: [current] })));
  if (during) await act(async () => pending.resolve(preview));
  else await userEvent.click(restore());
  await waitFor(() => expect(input).toHaveValue(repeat ? "原始提问\n\n原始提问" : "原始提问"));
  await waitFor(() => expect(input).toHaveFocus());
  expect(submit).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
  const pills = screen.getAllByRole("button", { name: /^\d+ 条批注$/ });
  expect(pills).toHaveLength(2);
  const draftPill = pills[1]!;
  expect.soft(draftPill).toHaveTextContent("1 条批注");
  await userEvent.click(draftPill);
  const dialog = await screen.findByRole("dialog", { name: "草稿批注" });
  expect.soft(dialog).toHaveTextContent(current.selectedText);
  expect.soft(dialog).not.toHaveTextContent("历史评论");
  if (current.comment) expect.soft(dialog).toHaveTextContent(current.comment);
  await userEvent.keyboard("{Escape}");
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  const sent = submit.mock.calls[0]![0];
  expect.soft(sent.responseAnnotations).toEqual([current]);
  const projection = sessionProjection(session);
  const validated = await validateRunReferences({
    inspectSession: async () => projection.snapshot,
    readSessionProjection: async () => projection,
    resolveFile: vi.fn(),
  }, { sessionId, responseAnnotations: sent.responseAnnotations });
  expect(validated).toEqual({ ok: true, fileReferences: [], responseAnnotations: [current] });
  await screen.findByText("测试提交");
});

it.each(["引导", "相似引导", "字面附件"])("同轮%s只发送被点消息的原文、图片和批注", async scenario => {
  const { input, submit, text } = await openPrompt({ scenario });
  const buttons = screen.getAllByRole("button", { name: "放回输入框" });
  expect(buttons).toHaveLength(2);
  await userEvent.click(buttons[1]!);
  await waitFor(() => expect(input).toHaveFocus());
  expect(input).toHaveValue(text);
  expect(submit).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  const sent = submit.mock.calls[0]![0];
  expect(sent.attachments?.map(item => item.artifactId)).toEqual(["second-img"]);
  expect(sent.responseAnnotations).toEqual([makeAnnotation({ annotationId: "second", comment: "第二条的批注" })]);
  expect(sent.userInput).toBe(text);
});

it.each([false, true])("运行中=%s，按住 Enter 放回时重复按键不提交，松开再按仅提交一次", async running => {
  const { input, submit, command } = await openPrompt({ image: false, stopped: !running, running });
  const user = userEvent.setup();
  restore().focus();
  expect(fireEvent.keyDown(restore(), { key: "Enter", repeat: true })).toBe(false);
  await user.keyboard("{Enter>}");
  await waitFor(() => expect(input).toHaveFocus());
  expect(input).toHaveValue("原始提问");
  for (let i = 0; i < 3; i++) fireEvent.keyDown(input, { key: "Enter", repeat: true });
  await user.keyboard("{/Enter}");
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(submit).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls[0]![0].userInput).toBe("原始提问");
});

it("回填同名不同图后再粘贴图片，三份附件都保留", async () => {
  const { input, submit } = await openPrompt({ scenario: "同名图片" });
  await userEvent.click(restore());
  expect(await screen.findAllByRole("button", { name: "移除 截图.png" })).toHaveLength(2);
  const file = new File(["b"], "新图.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([1]).buffer });
  fireEvent.paste(input, { clipboardData: { items: [{ kind: "file", type: file.type, getAsFile: () => file }] } });
  expect(await screen.findByRole("button", { name: "移除 新图.png" })).toBeVisible();
  expect(screen.getAllByRole("button", { name: "移除 截图.png" })).toHaveLength(2);
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls[0]![0].attachments?.map(item => item.id)).toEqual(["img", "img2", "new"]);
});

it("合并超出批注上限时保留完整草稿并给出提示", async () => {
  const store = sessionLocal.createSessionLocalStore();
  const factory = vi.spyOn(sessionLocal, "createSessionLocalStore").mockReturnValue(store);
  const { input, sessionId, submit } = await openPrompt().finally(() => factory.mockRestore());
  fireEvent.change(input, { target: { value: "保留草稿" } });
  const current = Array.from({ length: COMPOSER_REFERENCE_LIMITS.maxResponseAnnotations }, (_, i) =>
    makeAnnotation({ annotationId: "draft-" + i, assistantMessageId: "previous-" + i }));
  expect(validateResponseAnnotations(current).ok).toBe(true);
  expect(validateResponseAnnotations([...current, makeAnnotation()]).ok).toBe(false);
  act(() => store.update(sessionId, state => ({ ...state, annotationDraft: current })));
  await userEvent.click(restore());
  expect(store.get(sessionId).annotationDraft).toEqual(current);
  expect(input).toHaveValue("保留草稿");
  expect(screen.queryByRole("button", { name: "移除 截图.png" })).toBeNull();
  expect(await screen.findByText(/最多.*20.*批注/)).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
});

it("去重后恰好 20 条批注可以提交，重复放回同一图片只读一次预览", async () => {
  const store = sessionLocal.createSessionLocalStore();
  const factory = vi.spyOn(sessionLocal, "createSessionLocalStore").mockReturnValue(store);
  const read = vi.fn(async () => preview);
  const { input, sessionId, submit } = await openPrompt({ read }).finally(() => factory.mockRestore());
  const current = [makeAnnotation({ annotationId: "changed", comment: "新评论" }),
    ...Array.from({ length: 19 }, (_, i) => makeAnnotation({ annotationId: "cur-" + i, assistantMessageId: "other-" + i }))];
  act(() => store.update(sessionId, state => ({ ...state, annotationDraft: current })));
  await userEvent.click(restore());
  await waitFor(() => expect(input).toHaveFocus());
  read.mockClear();
  await userEvent.click(restore());
  await waitFor(() => expect(input).toHaveFocus());
  expect(read).not.toHaveBeenCalled();
  expect(input).toHaveValue("原始提问\n\n原始提问");
  expect(store.get(sessionId).annotationDraft).toEqual(current);
  expect(screen.getAllByRole("button", { name: "移除 截图.png" })).toHaveLength(1);
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  const sent = submit.mock.calls[0]![0];
  expect(sent.attachments?.map(item => item.artifactId)).toEqual(["img"]);
  expect(sent.responseAnnotations).toEqual(current);
  expect(validateResponseAnnotations(sent.responseAnnotations).ok).toBe(true);
});
