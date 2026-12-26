import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { encodeSessionLocator } from "@actspace/shared/session-locator";
import type { SubmitTaskInput, TaskCommand, TaskRecord, TaskSnapshot } from "@actspace/shared/runtime-v2";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { COORD_TAB, tabInfo } from "../components/space/model/space-selectors";
import { resetSpaceStores } from "../components/space/model/space-store-registry";
import { viewStore } from "../components/space/model/view-store";
import { SpaceDock } from "../components/space/session/SpaceDock";
import { TooltipProvider } from "../components/ui/Tooltip";
import { MOCK_SPACE_IDS } from "../mock/space-fixture";
import { projectTaskQueue } from "../session/message-queue";
import { createSessionLocalStore } from "../session/session-local-store";
import { RunTargetContext } from "../target/run-target-context";
import { setupBridge } from "./helpers/bridge";
import { legacyRunTarget } from "./helpers/workbench";

vi.mock("../components/space/session/use-space-agent-model", () => ({ useSpaceAgentModel: () => ({}) }));
afterEach(() => { cleanup(); resetSpaceStores(); viewStore.reset(); localStorage.clear(); });

const pendingTask = (id: string, content: TaskRecord["content"], acceptedSeq = 1): TaskRecord =>
  ({ taskId: id, submissionId: id, acceptedSeq, state: "pending", runId: null, targetRunId: null, continuationOf: null, content });

async function openDock(overrideSessionId?: string) {
  const { bridge } = setupBridge({}, "space");
  const spaceId = MOCK_SPACE_IDS.checkout;
  const result = await bridge.spaces.get(spaceId);
  if (!result.ok || !result.value) throw new Error("缺少 Space");
  const sessionId = overrideSessionId ?? tabInfo(result.value, COORD_TAB)?.sessionId;
  if (!sessionId) throw new Error("缺少协调会话");
  const localStore = createSessionLocalStore();
  const send = vi.fn(async () => {});
  const runs: { state: string; runId: string }[] = [];
  const queue = { tasks: { snapshot: () => ({ revision: 8, runs }), rememberSteer: vi.fn() }, command: vi.fn(async () => true), refresh: vi.fn(), onCommandFailed: vi.fn() };
  type Props = ComponentProps<typeof SpaceDock>;
  const runtime = { localStore, send, abort: vi.fn(), queue } as unknown as Props["runtime"];
  const transcript: Props["transcript"] = { sessionRecord: null, isStreaming: true, isAborting: false, isCompacting: false, inputHistory: [] };
  // 主栏正选着一台连不上的服务器。
  const mainTarget = legacyRunTarget({ runTarget: { kind: "remote", hostId: "other", hostName: "other" }, readiness: { state: "host-unavailable", hostState: "draining" } });
  render(<RunTargetContext.Provider value={mainTarget}><SpaceDock {...{ spaceId, sessionId, runtime, transcript }} tabKey={COORD_TAB} onSent={vi.fn()} /></RunTargetContext.Provider>);
  const input = await screen.findByPlaceholderText(/对协调 Agent 说/);
  const enter = (options = {}) => fireEvent.keyDown(input, { key: "Enter", ...options });
  const patch = (value: object) => act(() => localStore.update(sessionId, state => ({ ...state, ...value })));
  const setQueue = (...ids: string[]) => patch({ messageQueue: projectTaskQueue({ sessionId, revision: 8, paused: false, runs: [], queue: ids, tasks: ids.map((id, index) => pendingTask(id, id, index)) }) });
  return { input, enter, send, queue, runs, sessionId, patch, setQueue };
}

it("协调 Agent 运行中可以继续追问，主栏选着连不上的服务器也不影响", async () => {
  const { input, enter, send, queue, sessionId, setQueue } = await openDock();
  expect(input).toBeEnabled();
  expect(queue.refresh).toHaveBeenCalledExactlyOnceWith(sessionId);
  fireEvent.change(input, { target: { value: "第一条" } });
  enter();
  expect(send).toHaveBeenCalledExactlyOnceWith(sessionId, "第一条", expect.anything());
  expect(input).toHaveValue("");
  setQueue("第一条", "第二条");
  expect(screen.getByRole("region", { name: "消息队列" })).toHaveTextContent(/第一条.*第二条/);
});

it("空输入框按一次 Enter 引导第一条；有内容、组字、长按、等审批时都不引导", async () => {
  const { input, enter, send, queue, runs, sessionId, patch, setQueue } = await openDock();
  setQueue("甲", "乙");
  enter();
  expect(queue.command).not.toHaveBeenCalled(); // 还没真正开始运行
  runs.push({ state: "running", runId: "run-1" });
  enter({ repeat: true }); enter({ isComposing: true }); enter({ keyCode: 229 }); enter({ shiftKey: true }); enter({ metaKey: true });
  patch({ approvalPending: true });
  enter();
  expect(queue.command).not.toHaveBeenCalled();
  patch({ approvalPending: false });
  enter(); enter(); // 连按两下只引导一次
  expect(queue.command).toHaveBeenCalledExactlyOnceWith({ op: "designate", sessionId, taskId: "甲", runId: "run-1", revision: 8 });
  fireEvent.change(input, { target: { value: "新消息" } });
  enter();
  expect(send).toHaveBeenCalledTimes(1);
  expect(queue.command).toHaveBeenCalledTimes(1);
});

it("引导失败会报告，之后可以再试", async () => {
  const { enter, queue, runs, sessionId, setQueue } = await openDock();
  runs.push({ state: "running", runId: "run-1" });
  setQueue("甲");
  const failure = new Error("断开");
  queue.command.mockRejectedValueOnce(failure);
  await act(async () => { enter(); });
  expect(queue.onCommandFailed).toHaveBeenCalledExactlyOnceWith(sessionId, failure);
  enter();
  expect(queue.command).toHaveBeenCalledTimes(2);
});

it("成员来信不出现在协调 Agent 的托盘里，也不会被 Enter 引导", async () => {
  const { enter, queue, runs, sessionId, patch } = await openDock();
  runs.push({ state: "running", runId: "run-1" });
  const letter = { kind: "composer-task", prepared: "成员来信", original: {}, serviceCall: { sender: "agent" } } as unknown as TaskRecord["content"];
  const snapshot: TaskSnapshot = { sessionId, revision: 8, paused: false, runs: [], queue: ["mail", "mine"], tasks: [pendingTask("mail", letter), pendingTask("mine", "我的消息", 2)] };
  patch({ messageQueue: projectTaskQueue(snapshot) });
  expect(screen.getByText("我的消息")).toBeInTheDocument();
  expect(screen.queryByText("成员来信")).toBeNull();
  enter();
  expect(queue.command).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ taskId: "mine" }));
});

it("远端会话不套用本机的运行目标和队列", async () => {
  const { input, queue } = await openDock(encodeSessionLocator({ hostId: "other", sessionId: "remote" }));
  expect(input).toBeDisabled();
  expect(queue.refresh).not.toHaveBeenCalled();
});

/** 整个 App：协调会话里有一个正在运行的回合，Host 的提交和撤回由测试控制。 */
async function openApp(queued: string[] = []) {
  let sessionId = "";
  let tasks = queued.map((text, index) => pendingTask(text, text, index + 1));
  let revision = 1;
  const snapshot = (id: string): TaskSnapshot => id === sessionId
    ? { sessionId: id, revision, paused: false, tasks, queue: tasks.map(task => task.taskId), runs: [{ runId: "run-1", taskId: "earlier", configuration: {}, harness: { harnessId: "main", generationId: "g", revision: 1 }, state: "running", result: null }] }
    : { sessionId: id, revision: 1, paused: false, tasks: [], queue: [], runs: [] };
  const beforeCancel = vi.fn(async () => {});
  const command = vi.fn(async (input: TaskCommand) => {
    if (input.op === "cancel") { await beforeCancel(); tasks = tasks.filter(task => task.taskId !== input.taskId); revision += 1; }
    return { snapshot: snapshot(input.sessionId) };
  });
  const accept = (input: SubmitTaskInput) => {
    const task = pendingTask(input.submissionId, { kind: "composer-task", original: { userInput: input.userInput }, prepared: input.userInput }, 10 + revision);
    tasks = [...tasks, task]; revision += 1;
    return { task, revision, durableSeq: revision };
  };
  const submit = vi.fn(async (input: SubmitTaskInput): Promise<unknown> => accept(input));
  const { bridge } = setupBridge({ "tasks.command": command, "tasks.submit": submit }, "space");
  const space = await bridge.spaces.get(MOCK_SPACE_IDS.site);
  if (!space.ok || !space.value) throw new Error("缺少 Space");
  sessionId = tabInfo(space.value, COORD_TAB)?.sessionId ?? "";
  render(<TooltipProvider><App /></TooltipProvider>);
  await userEvent.click(await screen.findByText("官网活动页"));
  const input = await screen.findByPlaceholderText(/说一件事/);
  await screen.findByRole("button", { name: "停止 Agent" });
  const sendText = (text: string) => { fireEvent.change(input, { target: { value: text } }); fireEvent.keyDown(input, { key: "Enter" }); };
  return { input, sendText, submit, accept, beforeCancel, texts: () => submit.mock.calls.map(([value]) => value.userInput) };
}

it("连着发两条：后一条等前一条有结果再提交，被拒的那条放回输入框且不盖掉新打的字", async () => {
  const { input, sendText, submit, texts } = await openApp();
  let reject!: () => void;
  submit.mockImplementationOnce(() => new Promise(resolve => { reject = () => resolve({ status: "submission-failed", acknowledgement: "rejected", message: "被拒绝" }); }));
  sendText("第一条");
  sendText("第二条");
  fireEvent.change(input, { target: { value: "正在写" } });
  await waitFor(() => expect(texts()).toEqual(["第一条"]));
  await act(async () => { reject(); });
  await waitFor(() => expect(texts()).toEqual(["第一条", "第二条"]));
  expect(input).toHaveValue("第一条\n\n正在写");
  expect(await screen.findByText("被拒绝")).toBeInTheDocument();
  expect(within(await screen.findByRole("region", { name: "消息队列" })).getByText("第二条")).toBeInTheDocument();
});

it("取回排队消息编辑时，等待期间打的字接在后面", async () => {
  const { input, beforeCancel } = await openApp(["原消息"]);
  let finish!: () => void;
  beforeCancel.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  await userEvent.click(await screen.findByRole("button", { name: "更多操作：排队消息 1" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "编辑" }));
  await waitFor(() => expect(beforeCancel).toHaveBeenCalled());
  fireEvent.change(input, { target: { value: "补充" } });
  await act(async () => { finish(); });
  await waitFor(() => expect(input).toHaveValue("原消息\n\n补充"));
  expect(screen.queryByRole("region", { name: "消息队列" })).toBeNull();
});
