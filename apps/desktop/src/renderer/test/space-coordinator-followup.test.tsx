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

async function openDock(overrideSessionId?: string, flags: { isStreaming?: boolean; isCompacting?: boolean; isAborting?: boolean } = {}) {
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
  const transcript: Props["transcript"] = { sessionRecord: null, isStreaming: true, isAborting: false, isCompacting: false, inputHistory: [], ...flags };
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

it("Ctrl+Enter 不促发队首或打断输入法，等待审批和暂停时不丢草稿", async () => {
  const { input, enter, send, queue, runs, patch, setQueue } = await openDock();
  runs.push({ state: "running", runId: "run-1" });
  setQueue("保留队首");
  enter({ ctrlKey: true });
  fireEvent.change(input, { target: { value: "待发送" } });
  for (const flags of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { shiftKey: true }]) enter({ ctrlKey: true, ...flags });
  expect(send).not.toHaveBeenCalled();
  patch({ approvalPending: true });
  enter({ ctrlKey: true });
  expect(screen.getByText("等待审批时不能引导")).toBeVisible();
  patch({ approvalPending: false, messageQueue: { items: [], steering: [], paused: true } });
  enter({ ctrlKey: true });
  expect(input).toHaveValue("待发送");
  expect(send).not.toHaveBeenCalled();
  expect(queue.command).not.toHaveBeenCalled();
});

it.each([{ isCompacting: true }, { isAborting: true }, {}])("按下 Ctrl+Enter 时不可引导，不偷偷排队：%j", async flags => {
  const { input, enter, send, runs } = await openDock(undefined, flags);
  if (Object.keys(flags).length) runs.push({ state: "running", runId: "run-1" });
  fireEvent.change(input, { target: { value: "先保留" } });
  enter({ ctrlKey: true });
  expect(input).toHaveValue("先保留");
  expect(send).not.toHaveBeenCalled();
  expect(screen.getByText(/不能引导/)).toBeVisible();
});

it("空闲时 Ctrl+Enter 仍走普通发送", async () => {
  const { input, enter, send, sessionId } = await openDock(undefined, { isStreaming: false });
  fireEvent.change(input, { target: { value: "普通发送" } });
  enter({ ctrlKey: true });
  expect(send).toHaveBeenCalledExactlyOnceWith(sessionId, "普通发送", expect.not.objectContaining({ steerRunId: expect.anything() }));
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
    ? { sessionId: id, revision, paused: false, tasks, queue: tasks.filter(task => task.state === "pending").map(task => task.taskId), runs: [{ runId: "run-1", taskId: "earlier", configuration: {}, harness: { harnessId: "main", generationId: "g", revision: 1 }, state: "running", result: null }] }
    : { sessionId: id, revision: 1, paused: false, tasks: [], queue: [], runs: [] };
  const beforeCancel = vi.fn(async () => {});
  const command = vi.fn(async (input: TaskCommand) => {
    if (input.op === "cancel") { await beforeCancel(); tasks = tasks.filter(task => task.taskId !== input.taskId); revision += 1; }
    if (input.op === "designate") {
      if (input.revision !== revision) throw new Error("旧修订号");
      tasks = tasks.map(task => task.taskId === input.taskId ? { ...task, targetRunId: input.runId } : task);
      if (!input.runId) tasks = [...tasks.filter(task => task.taskId === input.taskId), ...tasks.filter(task => task.taskId !== input.taskId)];
      revision += 1;
    }
    return { snapshot: snapshot(input.sessionId) };
  });
  const accept = (input: SubmitTaskInput) => {
    const task = { ...pendingTask(`task-${revision}`, { kind: "composer-task", original: { userInput: input.userInput }, prepared: input.userInput }, 10 + revision), submissionId: input.submissionId };
    tasks = [...tasks, task]; revision += 1;
    return { task, revision, durableSeq: revision };
  };
  const submit = vi.fn(async (input: SubmitTaskInput): Promise<unknown> => accept(input));
  const { bridge, emit } = setupBridge({ "tasks.command": command, "tasks.submit": submit }, "space");
  const space = await bridge.spaces.get(MOCK_SPACE_IDS.site);
  if (!space.ok || !space.value) throw new Error("缺少 Space");
  sessionId = tabInfo(space.value, COORD_TAB)?.sessionId ?? "";
  render(<TooltipProvider><App /></TooltipProvider>);
  await userEvent.click(await screen.findByText("官网活动页"));
  const input = await screen.findByPlaceholderText(/说一件事/);
  await screen.findByRole("button", { name: "停止 Agent" });
  const sendText = (text: string) => { fireEvent.change(input, { target: { value: text } }); fireEvent.keyDown(input, { key: "Enter" }); };
  const holdDesignation = () => {
    const original = command.getMockImplementation()!;
    let release: (() => void) | undefined;
    command.mockImplementation(async value => {
      const response = await original(value);
      if (value.op === "designate" && value.runId) await new Promise<void>(resolve => { release = resolve; });
      return response;
    });
    return {
      held: () => waitFor(() => expect(release).toBeDefined()),
      release: () => act(async () => { release!(); }),
    };
  };
  const claim = () => act(async () => {
    tasks = tasks.map(task => task.targetRunId ? { ...task, state: "claimed", runId: task.targetRunId, targetRunId: null } : task);
    revision++;
    emit("sessionLive", { event: { kind: "journal-update", message: "task-queue-updated", sessionId } } as never);
  });
  const receive = (messageId: string) => act(async () => {
    emit("agentStream", { sessionId, type: "user_message_steered", turnId: "turn", agentRunId: "run-1", messageId });
  });
  return { input, sendText, submit, accept, beforeCancel, sessionId, command, holdDesignation, claim, receive, texts: () => submit.mock.calls.map(([value]) => value.userInput) };
}

it("Ctrl+Enter 只引导刚提交的任务，聊天流显示未读状态，撤回后回队首", async () => {
  const { input, submit, command, sessionId, accept } = await openApp(["原队首"]);
  let finish!: () => void;
  submit.mockImplementationOnce(value => new Promise(resolve => { finish = () => resolve(accept(value)); }));
  fireEvent.change(input, { target: { value: "补充要求" } });
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(input).toHaveValue("");
  expect(screen.getByText("发送中")).toBeVisible();
  expect(screen.getByText("补充要求")).toBeVisible();
  expect(screen.queryByText(/已发送 · 等待 Agent 读取/)).toBeNull();
  await act(async () => { finish(); });
  await waitFor(() => expect(command).toHaveBeenCalledWith({ op: "designate", sessionId, taskId: "task-1", runId: "run-1", revision: 2 }));
  expect(await screen.findByText("已发送 · 等待 Agent 读取")).toBeVisible();
  const tray = screen.getByRole("region", { name: "消息队列" });
  expect(tray).toHaveTextContent("原队首");
  expect(tray).not.toHaveTextContent("补充要求");
  expect(screen.getAllByText("补充要求")).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: /撤回/ }));
  await waitFor(() => expect(tray).toHaveTextContent(/补充要求.*原队首/));
  expect(screen.queryByText("已发送 · 等待 Agent 读取")).toBeNull();
  expect(submit).toHaveBeenCalledTimes(1);
});

it.each([false, true])("撤回再手动引导：领取早于指定回包，正文交接一次，先到的是实时事件：%s", async liveFirst => {
  const { input, holdDesignation, claim, receive, submit } = await openApp(["普通旧项"]);
  fireEvent.change(input, { target: { value: "补充X" } });
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  await userEvent.click(await screen.findByRole("button", { name: "撤回" }));
  const tray = screen.getByRole("region", { name: "消息队列" });
  expect(tray).toHaveTextContent(/补充X.*普通旧项/);
  const gate = holdDesignation();
  await userEvent.click(within(tray).getAllByRole("button", { name: "↳ 引导" })[0]);
  await gate.held();
  const assertDelivered = () => {
    expect(within(screen.getByLabelText("对话消息")).queryAllByText("补充X")).toHaveLength(1);
    expect(screen.queryByText("已发送 · 等待 Agent 读取")).toBeNull();
    expect(tray).not.toHaveTextContent("补充X");
    expect(tray).toHaveTextContent("普通旧项");
  };
  if (liveFirst) {
    await receive("task-1");
    assertDelivered();
    await gate.release();
    assertDelivered();
    await claim();
  } else {
    await claim();
    assertDelivered();
    await gate.release();
  }
  assertDelivered();
  await receive("task-1");
  assertDelivered();
  expect(submit).toHaveBeenCalledTimes(1);
});

it("未知回执原样重试：沿用旧提交标识，等待指定时只有聊天气泡，没有可操作的排队副本", async () => {
  const { input, holdDesignation, submit } = await openApp();
  const unknown = { status: "submission-failed", acknowledgement: "unknown", message: "断开" };
  submit.mockResolvedValueOnce(unknown).mockResolvedValueOnce(unknown);
  fireEvent.change(input, { target: { value: "未确认草稿" } });
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(input).toHaveValue("未确认草稿"));
  const gate = holdDesignation();
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  await gate.held();
  expect(submit).toHaveBeenCalledTimes(3);
  expect(new Set(submit.mock.calls.map(([value]) => value.submissionId)).size).toBe(1);
  expect(within(screen.getByLabelText("对话消息")).getByText("未确认草稿")).toBeVisible();
  expect(screen.queryByRole("region", { name: "消息队列" })).toBeNull();
  await gate.release();
  expect(screen.getByText("已发送 · 等待 Agent 读取")).toBeVisible();
  expect(screen.getAllByText("未确认草稿")).toHaveLength(1);
});

it("普通 Enter 两次 unknown，改按 Ctrl+Enter 沿用原 UUID 只指定回执任务，未读时不在托盘重复", async () => {
  const { input, holdDesignation, submit, command, sendText, sessionId, claim, receive } = await openApp(["原队首"]);
  const unknown = { status: "submission-failed", acknowledgement: "unknown", message: "断开" };
  submit.mockResolvedValueOnce(unknown).mockResolvedValueOnce(unknown);
  sendText("未确认的普通消息");
  await waitFor(() => expect(input).toHaveValue("未确认的普通消息"));
  const gate = holdDesignation();
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(command).toHaveBeenCalledWith({ op: "designate", sessionId, taskId: "task-1", runId: "run-1", revision: 2 }));
  await gate.held();
  const ids = submit.mock.calls.map(([value]) => value.submissionId);
  expect(ids).toHaveLength(3);
  expect(new Set(ids).size).toBe(1);
  expect(ids[0]).not.toMatch(/^desktop-steer-/);
  const flow = within(screen.getByLabelText("对话消息"));
  const tray = screen.getByRole("region", { name: "消息队列" });
  const assertUnique = () => {
    expect(flow.getAllByText("未确认的普通消息")).toHaveLength(1);
    expect(tray).toHaveTextContent("原队首");
    expect(tray).not.toHaveTextContent("未确认的普通消息");
  };
  assertUnique();
  expect(flow.getByText("发送中")).toBeVisible();
  await gate.release();
  assertUnique();
  expect(flow.getByText("已发送 · 等待 Agent 读取")).toBeVisible();
  expect(flow.getByRole("button", { name: "撤回" })).toBeEnabled();
  await claim();
  assertUnique();
  expect(flow.queryByText("已发送 · 等待 Agent 读取")).toBeNull();
  await receive("task-1");
  assertUnique();
  expect(command.mock.calls.filter(([value]) => value.op === "designate")).toHaveLength(1);
});

it("Ctrl+Enter 在 configure 期间运行结束，恢复草稿而非发到下一轮", async () => {
  const { input, submit, command, sessionId } = await openApp();
  const original = command.getMockImplementation()!;
  command.mockImplementation(value => value.op === "configure"
    ? Promise.resolve({ snapshot: { sessionId, revision: 10, paused: false, queue: [], tasks: [], runs: [] } })
    : original(value));
  fireEvent.change(input, { target: { value: "只给本轮" } });
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(input).toHaveValue("只给本轮"));
  expect(screen.getByText(/当前运行已变化/)).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
});

it("Ctrl+Enter 回执两次未知：用相同提交标识查到已接收的这一条，不多投一份", async () => {
  const { input, submit, command, accept } = await openApp(["保留队首"]);
  const unknown = { status: "submission-failed", acknowledgement: "unknown", message: "断开" };
  submit.mockImplementationOnce(async value => { accept(value); return unknown; }).mockResolvedValueOnce(unknown);
  fireEvent.change(input, { target: { value: "等确认" } });
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  expect(await screen.findByText("已发送 · 等待 Agent 读取")).toBeVisible();
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[0][0].submissionId).toBe(submit.mock.calls[1][0].submissionId);
  expect(command.mock.calls.filter(([value]) => value.op === "designate")).toEqual([[expect.objectContaining({ taskId: "task-1", runId: "run-1" })]]);
  expect(screen.getAllByText("等确认")).toHaveLength(1);
  expect(input).toHaveValue("");
});

it.each(["unknown", "rejected"])("Ctrl+Enter 没有接收证据时撤掉气泡并恢复草稿：%s", async acknowledgement => {
  const { input, submit, command } = await openApp();
  submit.mockResolvedValue({ status: "submission-failed", acknowledgement, message: "提交被拒" });
  fireEvent.change(input, { target: { value: "留在输入框" } });
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(input).toHaveValue("留在输入框"));
  expect(screen.queryByText("发送中")).toBeNull();
  expect(screen.queryByText("已发送 · 等待 Agent 读取")).toBeNull();
  expect(command.mock.calls.some(([value]) => value.op === "designate")).toBe(false);
  expect(submit).toHaveBeenCalledTimes(acknowledgement === "unknown" ? 2 : 1);
});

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
