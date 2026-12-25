import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SubmitTaskInput } from "@actspace/shared/runtime-v2";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { resetSpaceStores } from "../components/space/model/space-store-registry";
import { MOCK_SPACE_IDS } from "../mock/space-fixture";
import { viewActions, viewStore } from "../components/space/model/view-store";
import { TooltipProvider } from "../components/ui/Tooltip";
import { readPendingSubmission } from "../session/pending-submission";
import { createSessionLocalStore } from "../session/session-local-store";
import { recoverCoordinator, resumeCoordinator } from "../session/coordinator-submissions";
import { setupBridge } from "./helpers/bridge";

afterEach(() => { cleanup(); resetSpaceStores(); viewStore.reset(); localStorage.clear(); sessionStorage.clear(); });

async function openSpace(fail?: "rejected" | "unknown", delayConfigure = false) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const received: string[] = [];
  let accepting = false;
  const submit = vi.fn(async (input: SubmitTaskInput) => {
    if (input.userInput === "A") {
      await gate;
      if (fail && !accepting) return { status: "submission-failed", acknowledgement: fail, message: "拒绝 A" };
    }
    received.push(input.userInput);
    if (input.userInput === "B") return { status: "submission-failed", acknowledgement: "unknown", message: "未确认" };
    return { task: { taskId: input.submissionId }, revision: 1, durableSeq: 1 };
  });
  const configured: string[] = [];
  setupBridge({ "tasks.command": async command => {
    if (command.op === "configure") {
      configured.push(command.sessionId);
      if (delayConfigure && configured.length === 1) await gate;
    }
    return { snapshot: { sessionId: command.sessionId, revision: 1, paused: false, tasks: [], queue: [], runs: [] } };
  }, "tasks.submit": submit, "dialogs.selectImages": async () => ({ canceled: false, attachments: [
    { kind: "image", id: "b", name: "b.png", path: "/fixture/b.png", mimeType: "image/png" },
  ] }) }, "space");
  render(<TooltipProvider><App /></TooltipProvider>);
  fireEvent.click(await screen.findByText("官网活动页"));
  const input = await screen.findByPlaceholderText(/说一件事/);
  const send = (box: HTMLElement, text: string) => {
    fireEvent.change(box, { target: { value: text } });
    fireEvent.keyDown(box, { key: "Enter" });
  };
  if (delayConfigure) {
    await userEvent.click(screen.getByRole("button", { name: "添加 Agent、上下文或工具" }));
    await userEvent.click(await screen.findByRole("option", { name: /图片/ }));
    await screen.findByLabelText("已附加的图片 b.png");
  }
  send(input, "A");
  if (delayConfigure) await waitFor(() => expect(configured).toHaveLength(1));
  else await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  return { input, send, submit, received, release, configured, accept: () => { accepting = true; }, sessionId: configured[0] };
}

it("同 Space 等待 A 确认再交 B，不阻塞另一 Space，也不清掉 B 未确认记录", async () => {
  const { input, send, submit, received, release, sessionId } = await openSpace();
  send(input, "B");
  expect(input).toHaveValue("");
  await act(async () => viewActions.openSpace(MOCK_SPACE_IDS.checkout));
  send(await screen.findByPlaceholderText(/对协调 Agent 说/), "C");
  await waitFor(() => expect(received).toContain("C"));
  expect(received).toEqual(["C"]);
  expect(readPendingSubmission(sessionId)?.draft.text).toBe("A");
  await act(async () => release());
  await waitFor(() => expect(received).toEqual(["C", "A", "B", "B"]));
  const ids = submit.mock.calls.filter(([input]) => input.userInput === "B").map(([input]) => input.submissionId);
  expect(new Set(ids).size).toBe(1);
  expect(readPendingSubmission(sessionId)?.id).toBe(ids[0]);
});

it("A 延迟被拒时保留新草稿和附件，并可恢复 A", async () => {
  const { input, release, submit } = await openSpace("rejected");
  fireEvent.change(input, { target: { value: "未发送 B" } });
  await userEvent.click(screen.getByRole("button", { name: "添加 Agent、上下文或工具" }));
  await userEvent.click(await screen.findByRole("option", { name: /图片/ }));
  expect(await screen.findByLabelText("已附加的图片 b.png")).toBeInTheDocument();
  await act(async () => release());
  await screen.findByText("拒绝 A");
  expect(input).toHaveValue("未发送 B");
  expect(screen.getByLabelText("已附加的图片 b.png")).toBeInTheDocument();
  expect(submit).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(submit.mock.calls[1][0]).toMatchObject({ userInput: "A" });
  expect(submit.mock.calls[1][0].attachments).toBeUndefined();
  expect(input).toHaveValue("未发送 B");
  expect(screen.getByLabelText("已附加的图片 b.png")).toBeInTheDocument();
});

it.each(["rejected", "unknown"] as const)("A %s 时 B 单独等待，重试沿用未确认身份，不影响新输入", async failure => {
  const { input, send, submit, release, accept, sessionId } = await openSpace(failure);
  send(input, "B");
  fireEvent.change(input, { target: { value: "C" } });
  await act(async () => release());
  const name = failure === "unknown" ? "核对提交" : "重试";
  await screen.findByRole("button", { name });
  expect(input).toHaveValue("C");
  expect(submit.mock.calls.every(([call]) => call.userInput === "A")).toBe(true);
  expect(screen.getByRole("region", { name: "待提交消息" })).toHaveTextContent(/A.*B/);
  fireEvent.change(input, { target: { value: "改过的草稿" } });
  await act(async () => viewActions.openSpace(MOCK_SPACE_IDS.checkout));
  expect(screen.queryByRole("region", { name: "待提交消息" })).toBeNull();
  await act(async () => viewActions.openSpace(MOCK_SPACE_IDS.site));
  const back = await screen.findByPlaceholderText(/说一件事/);
  expect(back).toHaveValue("改过的草稿");
  accept();
  await userEvent.click(screen.getByRole("button", { name }));
  await waitFor(() => expect(readPendingSubmission(sessionId)?.draft.text).toBe("B"));
  const calls = submit.mock.calls.filter(([call]) => call.userInput === "A");
  if (failure === "unknown") expect(calls.map(([call]) => call)).toEqual(Array(3).fill(calls[0][0]));
  else expect(calls[1][0].submissionId).not.toBe(calls[0][0].submissionId);
  expect(back).toHaveValue("改过的草稿");
});

it("带附件的 A 还在 configure 时，B 可见但不先配置或提交", async () => {
  const { input, send, submit, configured, release, received } = await openSpace(undefined, true);
  send(input, "B");
  await act(async () => {});
  expect(configured).toHaveLength(1);
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByRole("region", { name: "待提交消息" })).toHaveTextContent("B");
  await act(async () => release());
  await waitFor(() => expect(received).toEqual(["A", "B", "B"]));
  expect(submit.mock.calls[0][0].attachments?.[0].name).toBe("b.png");
  expect(submit.mock.calls[1][0].attachments).toBeUndefined();
});

it("拒绝的带图消息可单独编辑，切换回来不重放旧文字", async () => {
  const { input, release, submit } = await openSpace("rejected", true);
  await act(async () => release());
  await screen.findByText("拒绝 A");
  expect(submit).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("button", { name: "编辑" }));
  expect(input).toHaveValue("A");
  expect(screen.getByLabelText("已附加的图片 b.png")).toBeInTheDocument();
  fireEvent.change(input, { target: { value: "新内容" } });
  await act(async () => viewActions.openSpace(MOCK_SPACE_IDS.checkout));
  await act(async () => viewActions.openSpace(MOCK_SPACE_IDS.site));
  expect(await screen.findByPlaceholderText(/说一件事/)).toHaveValue("新内容");
  expect(screen.getByLabelText("已附加的图片 b.png")).toBeInTheDocument();
});

it("重开后先核对未确认的 A，再提交 B，不自动重发", async () => {
  const { input, send, release, submit, sessionId } = await openSpace("unknown");
  send(input, "B");
  await act(async () => release());
  await screen.findByRole("button", { name: "核对提交" });
  cleanup();
  sessionStorage.clear();
  const reopened = createSessionLocalStore();
  recoverCoordinator(reopened, sessionId);
  const items = reopened.get(sessionId).coordinatorSubmissions!;
  expect(items.map(item => item.text)).toEqual(["A", "B"]);
  expect(items[0].ticket).toMatchObject({ id: submit.mock.calls[0][0].submissionId, agentRunId: submit.mock.calls[0][0].agentRunId, verify: true });
  expect(submit).toHaveBeenCalledTimes(2);
  const replay = vi.fn(async () => {});
  resumeCoordinator(reopened, sessionId, replay, items[0]);
  await waitFor(() => expect(replay).toHaveBeenCalledTimes(2));
  expect(replay).toHaveBeenNthCalledWith(1, sessionId, expect.objectContaining({ text: "A", ticket: items[0].ticket }));
  expect(replay).toHaveBeenNthCalledWith(2, sessionId, expect.objectContaining({ text: "B", ticket: items[1].ticket }));
});
