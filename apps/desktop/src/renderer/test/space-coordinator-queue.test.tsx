import { cleanup, fireEvent, render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { encodeSessionLocator } from "@actspace/shared/session-locator";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { COORD_TAB, tabInfo } from "../components/space/model/space-selectors";
import { resetSpaceStores } from "../components/space/model/space-store-registry";
import { SpaceDock } from "../components/space/session/SpaceDock";
import { MOCK_SPACE_IDS } from "../mock/space-fixture";
import { projectTaskQueue } from "../session/message-queue";
import { createSessionLocalStore } from "../session/session-local-store";
import { RunTargetContext } from "../target/run-target-context";
import { legacyRunTarget } from "./helpers/workbench";
import { setupBridge } from "./helpers/bridge";

vi.mock("../components/space/session/use-space-agent-model", () => ({ useSpaceAgentModel: () => ({}) }));
afterEach(() => { cleanup(); resetSpaceStores(); });

async function openDock(overrideSessionId?: string, isStreaming = true) {
  const { bridge } = setupBridge({ "dialogs.selectImages": async () => ({ canceled: false,
    attachments: [{ id: "img", name: "only.png", kind: "image", path: "/fixture/only.png", mimeType: "image/png" }],
  }) }, "space");
  const spaceId = MOCK_SPACE_IDS.checkout;
  const result = await bridge.spaces.get(spaceId);
  if (!result.ok || !result.value) throw new Error("缺少 Space");
  const sessionId = overrideSessionId ?? tabInfo(result.value, COORD_TAB)?.sessionId;
  if (!sessionId) throw new Error("缺少会话");
  const localStore = createSessionLocalStore();
  const send = vi.fn();
  const abort = vi.fn();
  const taskCommand = vi.fn(async () => true);
  const runs: { state: string; runId: string }[] = [];
  const snapshot = vi.fn(() => ({ revision: 8, runs }));
  const refreshTaskQueue = vi.fn(async () => {});
  const queueRuntime = { taskQueue: { snapshot, rememberSteer: vi.fn() }, taskCommand, refreshTaskQueue, onFailure: vi.fn() };
  type Props = ComponentProps<typeof SpaceDock>;
  const runtime = { localStore, send, abort, queueRuntime } as unknown as Props["runtime"];
  const transcript = { messages: [], live: { isStreaming } } as unknown as Props["transcript"];
  render(<RunTargetContext.Provider value={legacyRunTarget({ runTarget: { kind: "remote", hostId: "other", hostName: "other" }, readiness: { state: "host-unavailable", hostState: "draining" } })}><SpaceDock {...{ spaceId, sessionId, runtime, transcript }} tabKey={COORD_TAB} onSent={vi.fn()} /></RunTargetContext.Provider>);
  const input = await screen.findByPlaceholderText(/对协调 Agent 说/);
  input.focus();
  const enter = (options = {}) => fireEvent.keyDown(input, { key: "Enter", ...options });
  const setQueue = (...ids: string[]) => act(() => localStore.update(sessionId, state => ({ ...state, messageQueue: { paused: false, steering: [], items: ids.map(id => ({ id, text: id, kind: "message", options: {} })) } })));
  return { input, enter, send, abort, taskCommand, runs, sessionId, setQueue, refreshTaskQueue, localStore };
}

it("协调者刚启动可排队，运行后空输入回车只引导队首，不重复发送或停止", async () => {
  const { input, enter, send, abort, taskCommand, runs, sessionId, setQueue, refreshTaskQueue, localStore } = await openDock();
  expect(input).toBeEnabled();
  expect(refreshTaskQueue).toHaveBeenCalledWith(sessionId);
  fireEvent.change(input, { target: { value: "第一条" } });
  enter();
  expect(send).toHaveBeenCalledExactlyOnceWith(sessionId, "第一条", expect.anything());
  setQueue("第一条");
  enter();
  expect(taskCommand).not.toHaveBeenCalled();
  runs.push({ state: "running", runId: "coord-run" });
  fireEvent.change(input, { target: { value: "第二条" } });
  enter();
  expect(send).toHaveBeenCalledTimes(2);
  setQueue("第一条", "第二条");
  expect(screen.getByRole("region", { name: "消息队列" })).toHaveTextContent(/第一条.*第二条/);
  enter({ repeat: true }); enter({ isComposing: true }); enter({ keyCode: 229 }); enter({ shiftKey: true }); enter({ metaKey: true });
  act(() => localStore.update(sessionId, state => ({ ...state, approvalPending: true })));
  enter();
  expect(taskCommand).not.toHaveBeenCalled();
  act(() => localStore.update(sessionId, state => ({ ...state, approvalPending: false })));
  enter(); enter();
  expect(taskCommand).toHaveBeenCalledExactlyOnceWith({ op: "designate", sessionId, taskId: "第一条", runId: "coord-run", revision: 8 });
  setQueue();
  enter();
  expect(taskCommand).toHaveBeenCalledTimes(1);
  expect(abort).not.toHaveBeenCalled();
});

it("协调者运行中提交失败保留输入", async () => {
  const { input, enter, send } = await openDock();
  send.mockRejectedValueOnce(new Error("提交未成功"));
  fireEvent.change(input, { target: { value: "保留我" } });
  enter();
  expect(await screen.findByText("提交未成功")).toBeInTheDocument();
  expect(input).toHaveValue("保留我");
});

it("成员信件不进入协调者用户队列；引导失败后可重试，停止仍只作用于协调会话", async () => {
  const { enter, sessionId, localStore, runs, taskCommand, abort } = await openDock();
  runs.push({ state: "running", runId: "coordinator" });
  const messageQueue = projectTaskQueue({ sessionId, revision: 8, paused: false, runs: [], queue: ["mail", "user"],
    tasks: ["mail", "user"].map((id, index) => ({ taskId: id, submissionId: id, acceptedSeq: index + 1, state: "pending", runId: null, targetRunId: null, continuationOf: null,
      content: index ? "我的消息" : { kind: "composer-task", prepared: "成员信件", original: { sender: "agent" }, serviceCall: { sender: "agent" } } })),
  });
  act(() => localStore.update(sessionId, state => ({ ...state, messageQueue })));
  expect(screen.queryByText("成员信件")).toBeNull();
  taskCommand.mockRejectedValueOnce(new Error("读取失败"));
  await act(async () => { enter(); });
  expect(screen.getByText("我的消息")).toBeVisible();
  enter();
  expect(taskCommand).toHaveBeenCalledTimes(2);
  expect(taskCommand).toHaveBeenCalledWith(expect.objectContaining({ op: "designate", sessionId, taskId: "user" }));
  fireEvent.click(screen.getByRole("button", { name: "停止 Agent" }));
  expect(abort).toHaveBeenCalledExactlyOnceWith(sessionId);
});

it("真正的远端会话不能套用本机协调者的运行目标或队列", async () => {
  const { input, refreshTaskQueue } = await openDock(encodeSessionLocator({ hostId: "other", sessionId: "remote" }));
  expect(input).toBeDisabled();
  expect(refreshTaskQueue).not.toHaveBeenCalled();
});

it.each([false, true])("协调者只附图片时回车只提交一次，不引导队首（运行中 %s）", async running => {
  const { input, enter, runs, send, taskCommand, sessionId, setQueue } = await openDock(undefined, running);
  if (running) {
    runs.push({ state: "running", runId: "coord-run" });
    setQueue("队首");
  }
  await userEvent.click(screen.getByRole("button", { name: "添加 Agent、上下文或工具" }));
  await userEvent.click(await screen.findByRole("option", { name: /图片/ }));
  await screen.findByLabelText("已附加的图片 only.png");
  enter({ isComposing: true });
  enter({ keyCode: 229 });
  enter({ shiftKey: true });
  expect(send).not.toHaveBeenCalled();
  enter();
  expect(send).toHaveBeenCalledExactlyOnceWith(sessionId, "", expect.objectContaining({
    attachments: [expect.objectContaining({ name: "only.png" })],
  }));
  enter({ repeat: true });
  expect(send).toHaveBeenCalledTimes(1);
  expect(taskCommand).not.toHaveBeenCalled();
  if (running) {
    enter();
    expect(taskCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ op: "designate", taskId: "队首" }));
    expect(send).toHaveBeenCalledTimes(1);
  }
  fireEvent.change(input, { target: { value: "下一条" } });
  enter({ repeat: true });
  expect(input).toHaveValue("下一条");
  expect(send).toHaveBeenCalledTimes(1);
});
