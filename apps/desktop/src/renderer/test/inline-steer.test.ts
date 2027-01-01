import { describe, expect, it, vi } from "vitest";
import type { SessionEventEnvelopeV1, TaskRecord, TaskSnapshot } from "@actspace/shared/runtime-v2";
import type { MessageBlock } from "@actspace/shared";
import { createLiveRunStore } from "@actspace/client/live";
import { designateAcceptedSteer, splitInlineSteers } from "../session/inline-steer";
import { newInlineSubmissionId, projectTaskQueue } from "../session/message-queue";
import { applyTaskSnapshot, createTaskQueueStore } from "../session/task-queue";
import { mergeTranscript } from "../session/transcript";

const supplemental = (taskId: string): TaskRecord => ({
  taskId, submissionId: newInlineSubmissionId(), acceptedSeq: 3, continuationOf: null, state: "pending", targetRunId: "run", runId: null,
  content: { kind: "composer-task", original: { userInput: "同文", attachments: [{ kind: "file", id: "att", name: "说明.txt" }],
    fileReferences: [{ path: "说明.txt" }], responseAnnotations: [{ annotationId: "note" }] }, prepared: "同文" },
});
function snapshot(revision: number, tasks: TaskRecord[]): TaskSnapshot {
  return { revision, sessionId: "s", paused: false, tasks, queue: tasks.filter(task => task.state === "pending").map(task => task.taskId),
    runs: [{ runId: "run", taskId: "initial", state: "running", result: null, configuration: {}, harness: { harnessId: "main", generationId: "g", revision: 1 } }] };
}

describe("Ctrl+Enter 快照和实时领取", () => {
  it.each([true, false])("刷新恢复两条同文补充，先到的是实时领取：%s", liveFirst => {
    const tasks = createTaskQueueStore();
    const runs = createLiveRunStore();
    const a = supplemental("a"); const b = supplemental("b");
    expect(a.submissionId).not.toBe(b.submissionId);
    const manual = { ...supplemental("manual"), submissionId: "earlier" };
    const pending = snapshot(5, [a, b, manual]);
    const applied = vi.fn();
    const effects = { tasks, runs, patchLocal: applied, notice: vi.fn(), refreshSession: vi.fn() };
    applyTaskSnapshot(pending, effects);
    const rows = () => splitInlineSteers(applied.mock.calls.at(-1)![1].messageQueue);
    expect(rows().inlineSteers?.map(item => item.taskId)).toEqual(["a", "b"]);
    expect(rows().queue.steering.map(item => item.id)).toEqual(["manual"]);
    const receive = () => runs.applyStreamEvent({ type: "user_message_steered", sessionId: "s", agentRunId: "run", turnId: "turn", messageId: "a" },
      (id, messageId) => tasks.takeSteer(messageId, id, "run"));
    if (liveFirst) {
      receive();
      applyTaskSnapshot(pending, effects); // 晚到的指定回包不能把待领取行加回来
      expect(rows().inlineSteers?.map(item => item.taskId)).toEqual(["b"]);
    }
    const claimed = snapshot(6, [{ ...a, state: "claimed", runId: "run", targetRunId: null }, b, manual]);
    applyTaskSnapshot(claimed, effects);
    receive();
    applyTaskSnapshot(claimed, effects);
    expect(rows().inlineSteers?.map(item => item.taskId)).toEqual(["b"]);
    const live = runs.view("s");
    expect(live.blocks.filter(item => item.kind === "user")).toEqual([expect.objectContaining({
      id: "turn:run:steer:a", content: "同文", attachments: [expect.objectContaining({ id: "att" })],
      fileReferences: [{ path: "说明.txt" }], responseAnnotations: [{ annotationId: "note" }],
    })]);
    const blocks: MessageBlock[] = ["initial", "a"].map((_, i) => ({
      kind: "user", id: `v2-${i + 8}`, runId: "run", renderKey: `turn:run:user:${i}`, sourceSeq: i + 8, content: "同文", createdAt: "now",
    }));
    const journal = ["initial", "a"].map((messageId, i) => ({ seq: i + 8, type: "user/message", data: { agentRunId: "run", messageId } })) as unknown as SessionEventEnvelopeV1[];
    const merged = mergeTranscript({ journal, blocks, events: [] }, live, { compactionFailure: undefined, isStreaming: true });
    expect(merged.filter(item => item.kind === "user").map(item => item.id)).toEqual(["v2-8", "v2-9"]);
    // 未领取的另一条在回合结束时恢复为普通排队消息，不因正文相同误删。
    const returned = projectTaskQueue(snapshot(7, [{ ...b, targetRunId: null }]));
    expect(splitInlineSteers(returned).queue.items.map(item => item.id)).toEqual(["b"]);
    expect(splitInlineSteers(returned).inlineSteers).toBeUndefined();
  });

  it.each([0, 1, 2])("撤回 B 后引导，领取顺序是 B→A，不是接纳顺序；先到的实时事件数 %i", count => {
    const tasks = createTaskQueueStore();
    const runs = createLiveRunStore();
    const effects = { tasks, runs, patchLocal: vi.fn(), notice: vi.fn(), refreshSession: vi.fn() };
    const accepted = [supplemental("a"), supplemental("b")];
    const projected = { ...snapshot(6, accepted), queue: ["b", "a"] };
    applyTaskSnapshot(projected, effects); // 相当于刷新后从 Host 恢复的第一份快照
    const order = ["b", "a"];
    const receive = (messageId: string) => runs.applyStreamEvent({ type: "user_message_steered", sessionId: "s", agentRunId: "run", turnId: "turn", messageId },
      (id, key) => tasks.takeSteer(key, id, "run"));
    order.slice(0, count).forEach(receive);
    const claimed = snapshot(7, accepted.map(task => ({ ...task, state: "claimed", runId: "run", targetRunId: null })));
    applyTaskSnapshot(claimed, effects);
    const visible = () => runs.view("s").blocks.filter(b => b.kind === "user").map(b => b.id);
    const expected = order.map(id => `turn:run:steer:${id}`);
    expect(visible()).toEqual(expected);
    applyTaskSnapshot(projected, effects); // 晚到的旧指定回包
    order.forEach(receive);
    expect(visible()).toEqual(expected);
    expect(effects.patchLocal.mock.calls.at(-1)![1].messageQueue.steering).toHaveLength(0);
  });

  it.each([
    ["O→I", 0], ["O→I", 1], ["O→I", 2], ["I→O", 0], ["I→O", 1], ["I→O", 2],
  ] as const)("混合手动与快捷键引导 %s，已有 %i 条实时事件，按领取顺序各显示一次", (direction, early) => {
    const tasks = createTaskQueueStore();
    const runs = createLiveRunStore();
    const patchLocal = vi.fn();
    const effects = { tasks, runs, patchLocal, notice: vi.fn(), refreshSession: vi.fn() };
    const order = direction === "O→I" ? ["O", "I"] : ["I", "O"];
    const ordinary = { ...supplemental("O"), submissionId: crypto.randomUUID(), content: "普通O" };
    const inline = { ...supplemental("I"), content: "内联I" };
    const unrelated = { ...supplemental("other"), submissionId: crypto.randomUUID(), targetRunId: null };
    const pending = { ...snapshot(1, [ordinary, unrelated, inline]), queue: [order[0], "other", order[1]] };
    const visible = () => runs.view("s").blocks.filter(block => block.kind === "user").map(block => block.content);
    const emit = (messageId: string) => runs.applyStreamEvent({ type: "user_message_steered", sessionId: "s", agentRunId: "run", turnId: "turn", messageId },
      (id, key) => tasks.takeSteer(key, id, "run"));
    const manualItem = projectTaskQueue(pending).steering.find(item => item.id === "O")!;
    tasks.rememberSteer("s", "O", manualItem, "run");
    applyTaskSnapshot(pending, effects);
    expect(visible()).toEqual([]);
    expect(splitInlineSteers(patchLocal.mock.calls.at(-1)![1].messageQueue).queue.steering).toEqual([manualItem]);
    order.slice(0, early).forEach(emit);
    const claimed = snapshot(2, pending.tasks.map(task => task.targetRunId ? { ...task, state: "claimed", targetRunId: null, runId: "run" } : task));
    applyTaskSnapshot(claimed, effects);
    const expected = order.map(id => id === "O" ? "普通O" : "内联I");
    expect(visible()).toEqual(expected);
    applyTaskSnapshot(pending, effects);
    order.forEach(emit);
    applyTaskSnapshot(claimed, effects);
    expect(visible()).toEqual(expected);
    expect(patchLocal.mock.calls.at(-1)![1].messageQueue.items.map((item: { id: string }) => item.id)).toEqual(["other"]);
  });

  it("普通 UUID 改用快捷键：切走重挂仍在聊天，冷启动保留指定事实和撤回入口", () => {
    const retry = { ...supplemental("retry"), submissionId: crypto.randomUUID() };
    const inline = supplemental("inline");
    const pending = snapshot(5, [retry, inline]);
    const project = (tasks: ReturnType<typeof createTaskQueueStore>) => {
      const patchLocal = vi.fn();
      applyTaskSnapshot(pending, { tasks, runs: createLiveRunStore(), patchLocal, notice: vi.fn(), refreshSession: vi.fn() });
      return splitInlineSteers(patchLocal.mock.calls.at(-1)![1].messageQueue);
    };
    const current = createTaskQueueStore();
    current.rememberOptions("s", retry.submissionId, { mode: "agent", selectedSkills: [], steerRunId: "run" });
    expect(project(current).inlineSteers?.map(row => row.taskId)).toEqual(["retry", "inline"]);
    const remounted = project(current);
    expect(remounted.inlineSteers?.map(row => row.taskId)).toEqual(["retry", "inline"]);
    expect(remounted.queue.steering).toHaveLength(0);
    const cold = project(createTaskQueueStore());
    expect(cold.inlineSteers?.map(row => row.taskId)).toEqual(["inline"]);
    expect(cold.queue.steering.map(row => row.id)).toEqual(["retry"]);
    expect(cold.queue.items).toHaveLength(0);
  });

  it("领取后冷启动：没有领取前队列时等历史，不能根据任务接纳顺序捏造用户块", () => {
    const tasks = createTaskQueueStore();
    const runs = createLiveRunStore();
    const accepted = [supplemental("a"), supplemental("b")];
    const claimed = snapshot(7, accepted.map(task => ({ ...task, state: "claimed", runId: "run", targetRunId: null })));
    applyTaskSnapshot(claimed, { tasks, runs, patchLocal: vi.fn(), notice: vi.fn(), refreshSession: vi.fn() });
    const live = runs.view("s");
    expect(live.blocks.filter(block => block.kind === "user")).toHaveLength(0);
    const blocks: MessageBlock[] = ["B", "A"].map((content, i) => ({
      kind: "user", id: `v2-${i + 8}`, runId: "run", renderKey: `turn:run:user:${i}`, sourceSeq: i + 8, content, createdAt: "now",
    }));
    const merged = mergeTranscript({ blocks, events: [] }, live, { compactionFailure: undefined, isStreaming: true });
    expect(merged.filter(block => block.kind === "user")).toEqual(blocks);
  });

  it("错误运行或错误提交的领取不能先把真正的补充从缓存删掉", () => {
    const tasks = createTaskQueueStore();
    const task = supplemental("a");
    const item = projectTaskQueue(snapshot(1, [task])).steering[0];
    tasks.rememberSteer("s", item.id, item, "run");
    const claimed = { ...task, state: "claimed" as const, targetRunId: null, runId: "run" };
    expect(tasks.reconcileSteer("s", { ...claimed, runId: "other" })).toBeUndefined();
    expect(tasks.reconcileSteer("s", { ...claimed, submissionId: "other" })).toBeUndefined();
    expect(tasks.reconcileSteer("s", claimed)).toBe(item);
    expect(tasks.takeSteer(item.id, "s", "run")).toBeUndefined();
  });

  it("同一个任务号在不同会话或运行不能串用领取正文", () => {
    const tasks = createTaskQueueStore();
    const item = projectTaskQueue(snapshot(1, [supplemental("duplicate")])).steering[0];
    tasks.rememberSteer("s", item.id, item, "run");
    tasks.rememberSteer("other", item.id, { ...item, text: "别的会话" }, "run");
    expect(tasks.takeSteer(item.id, "s", "old")).toBeUndefined();
    expect(tasks.takeSteer(item.id, "other", "run")?.text).toBe("别的会话");
    expect(tasks.takeSteer(item.id, "s", "run")?.text).toBe("同文");
    expect(tasks.takeSteer(item.id, "s", "run")).toBeUndefined();
  });

  it.each(["designated", "claimed"])("原普通提交已经 %s，不再重复指定", async state => {
    const tasks = createTaskQueueStore();
    const original = { ...supplemental("retry"), submissionId: crypto.randomUUID(), targetRunId: null };
    const latest = state === "designated" ? { ...original, targetRunId: "run" } : { ...original, state: "claimed" as const, runId: "run" };
    tasks.accept(snapshot(3, [latest]));
    const runtime = { tasks, command: vi.fn(), refresh: vi.fn(), onCommandFailed: vi.fn() };
    const notice = vi.fn();
    await designateAcceptedSteer(runtime, "s", "run", { task: original, revision: 1, durableSeq: null }, true, notice);
    expect(runtime.command).not.toHaveBeenCalled();
    expect(notice).not.toHaveBeenCalled();
  });

  it("接纳后运行已换或审批阻塞，不指定其他运行，也不把队首错当刚提交的消息", async () => {
    const tasks = createTaskQueueStore();
    const item = { ...supplemental("mine"), targetRunId: null };
    tasks.accept(snapshot(5, [{ ...supplemental("first"), targetRunId: null }, item]));
    const runtime = { tasks, command: vi.fn(), refresh: vi.fn(), onCommandFailed: vi.fn() };
    const receipt = { task: item, revision: 5, durableSeq: null };
    const notice = vi.fn();
    await designateAcceptedSteer(runtime, "s", "old-run", receipt, true, notice);
    await designateAcceptedSteer(runtime, "s", "run", receipt, false, notice);
    expect(runtime.command).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledTimes(2);
    expect(notice).toHaveBeenCalledWith("无法引导当前运行，消息已加入队列。");
  });
});
