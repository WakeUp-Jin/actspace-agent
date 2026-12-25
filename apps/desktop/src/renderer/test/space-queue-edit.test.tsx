import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SubmitTaskInput, TaskCommand, TaskRecord } from "@actspace/shared/runtime-v2";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { COORD_TAB, tabInfo } from "../components/space/model/space-selectors";
import { resetSpaceStores } from "../components/space/model/space-store-registry";
import { viewActions, viewStore } from "../components/space/model/view-store";
import { TooltipProvider } from "../components/ui/Tooltip";
import { MOCK_SPACE_IDS } from "../mock/space-fixture";
import { setupBridge } from "./helpers/bridge";

afterEach(() => { cleanup(); resetSpaceStores(); viewStore.reset(); localStorage.clear(); });

async function startEdit(refuse = false) {
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const image = (id: string) => ({ id, kind: "image" as const, name: id + ".png", path: "/fixture/" + id + ".png", mimeType: "image/png" });
  const task: TaskRecord = { taskId: "host-A", submissionId: "sent-A", state: "pending", runId: null, targetRunId: null, continuationOf: null, acceptedSeq: 1,
    content: { kind: "composer-task", original: { userInput: "原消息 A", attachments: [image("a")] }, prepared: [] } };
  let id: string | undefined;
  let removed = false;
  const command = vi.fn(async (input: TaskCommand) => {
    if (input.op === "cancel") {
      await gate;
      if (refuse) throw new Error("拒绝撤回");
      removed = true;
    }
    const queued = input.sessionId === id && !removed;
    return { snapshot: { sessionId: input.sessionId, revision: removed ? 2 : 1, paused: false, runs: [],
      tasks: queued ? [task] : [], queue: queued ? [task.taskId] : [] } };
  });
  const submit = vi.fn(async (input: SubmitTaskInput) => ({ task: { taskId: input.submissionId }, revision: 3, durableSeq: 3 }));
  const { bridge } = setupBridge({ "tasks.command": command, "tasks.submit": submit,
    "dialogs.selectImages": async () => ({ canceled: false, attachments: [image("b")] }) }, "space");
  const space = await bridge.spaces.get(MOCK_SPACE_IDS.site);
  if (!space.ok || !space.value) throw new Error("缺少 Space");
  id = tabInfo(space.value, COORD_TAB)?.sessionId ?? undefined;
  if (!id) throw new Error("缺少协调会话");
  render(<TooltipProvider><App /></TooltipProvider>);
  await userEvent.click(await screen.findByText("官网活动页"));
  const input = await screen.findByPlaceholderText(/说一件事/);
  await userEvent.click(await screen.findByRole("button", { name: "更多操作：排队消息 1" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "编辑" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith(expect.objectContaining({ sessionId: id, op: "cancel", taskId: "host-A" })));
  const addB = async (text = "草稿 B") => {
    if (text) fireEvent.change(input, { target: { value: text } });
    await userEvent.click(screen.getByRole("button", { name: "添加 Agent、上下文或工具" }));
    await userEvent.click(await screen.findByRole("option", { name: /图片/ }));
    await screen.findByLabelText("已附加的图片 b.png");
  };
  return { input, addB, submit, finish: () => act(async () => finish()) };
}

it.each([false, true])("编辑撤回期间写入的草稿和图片保留，原消息单独取回（切换 Space %s）", async switched => {
  const { input, addB, submit, finish } = await startEdit();
  await addB();
  if (switched) await act(async () => viewActions.openSpace(MOCK_SPACE_IDS.checkout));
  await finish();
  if (switched) {
    expect(await screen.findByPlaceholderText(/对协调 Agent 说/)).toHaveValue("");
    expect(screen.queryByText(/原消息 A/)).toBeNull();
    await act(async () => viewActions.openSpace(MOCK_SPACE_IDS.site));
  }
  const box = switched ? await screen.findByPlaceholderText(/说一件事/) : input;
  expect(box).toHaveValue("草稿 B");
  expect(screen.getByLabelText("已附加的图片 b.png")).toBeInTheDocument();
  expect(screen.queryByLabelText("已附加的图片 a.png")).toBeNull();
  expect(screen.getByRole("button", { name: "取回编辑" })).toBeDisabled();
  expect(submit).not.toHaveBeenCalled();
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls[0][0]).toMatchObject({ userInput: "草稿 B", attachments: [{ name: "b.png" }] });
  await userEvent.click(screen.getByRole("button", { name: "取回编辑" }));
  expect(box).toHaveValue("原消息 A");
  expect(screen.getByLabelText("已附加的图片 a.png")).toBeInTheDocument();
  expect(screen.queryByLabelText("已附加的图片 b.png")).toBeNull();
  expect(submit).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(submit.mock.calls[1][0]).toMatchObject({ userInput: "原消息 A", attachments: [{ name: "a.png" }] });
  const freshId = submit.mock.calls[1][0].submissionId;
  expect(freshId).toBeTruthy();
  expect(freshId).not.toBe("sent-A");
  expect(freshId).not.toBe(submit.mock.calls[0][0].submissionId);
  expect(screen.queryByRole("button", { name: "取回编辑" })).toBeNull();
});

it("撤回回执也不能覆盖只有图片的新草稿", async () => {
  const { input, addB, finish, submit } = await startEdit();
  await addB("");
  await finish();
  expect(input).toHaveValue("");
  expect(screen.getByLabelText("已附加的图片 b.png")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "取回编辑" })).toBeDisabled();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls[0][0]).toMatchObject({ userInput: "", attachments: [{ name: "b.png" }] });
  expect(screen.getByRole("button", { name: "取回编辑" })).toBeEnabled();
});

it("等待撤回期间仍能提交新消息，回执到达时按最新的空输入框恢复", async () => {
  const { input, addB, finish, submit } = await startEdit();
  await addB();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls[0][0]).toMatchObject({ userInput: "草稿 B", attachments: [{ name: "b.png" }] });
  await finish();
  expect(input).toHaveValue("原消息 A");
  expect(screen.getByLabelText("已附加的图片 a.png")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "取回编辑" })).toBeNull();
  expect(submit).toHaveBeenCalledTimes(1);
});

it("撤回失败时 Host 队列和新草稿各自保留", async () => {
  const { input, addB, finish, submit } = await startEdit(true);
  await addB();
  await finish();
  expect(screen.getByRole("region", { name: "消息队列" })).toHaveTextContent("原消息 A");
  expect(input).toHaveValue("草稿 B");
  expect(screen.getByLabelText("已附加的图片 b.png")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "取回编辑" })).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

it("撤回时输入仍空则直接恢复到原输入框", async () => {
  const { input, finish, submit } = await startEdit();
  await finish();
  expect(input).toHaveValue("原消息 A");
  expect(screen.getByLabelText("已附加的图片 a.png")).toBeInTheDocument();
  expect(submit).not.toHaveBeenCalled();
});
