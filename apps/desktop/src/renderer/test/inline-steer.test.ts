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
