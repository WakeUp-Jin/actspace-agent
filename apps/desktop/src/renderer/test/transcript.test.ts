import { describe, expect, it } from "vitest";
import { createMessageBlocks, type MessageBlock, type SessionEvent, type SessionRecord } from "@actspace/shared";
import { projectChatWindow } from "@actspace/client";
import { mergeTranscript, type DurableTranscript, type LiveTranscript, type LocalTranscript } from "../session/transcript";
import { createCompactionBlock, createEmptyStreamingState, streamingStateToBlocks, type StreamingState } from "@actspace/client/live";
import { recordProjectionFixture } from "./projection-fixture";

// 14 T14：mergeTranscript 按 runId 归属，旧实现按 renderKey 前缀 / `:tool:` 子串归属；两者必须深度相等。
// 输入都由真实生产者产出：durable 走 recordProjectionFixture → projectChatWindow，live 走 streamingStateToBlocks。

const SESSION = "s-transcript";
const TIME = "2026-10-06T00:00:00.000Z";
const NO_LOCAL: LocalTranscript = { compactionFailure: undefined, isStreaming: false };

function event(id: string, agentRunId: string, type: SessionEvent["type"], payload: Record<string, unknown>): SessionEvent {
  return { id, sessionId: SESSION, agentRunId, type, timestamp: TIME, schemaVersion: 2, payload } as SessionEvent;
}

function turnEvents(runId: string, prefix: string, user: string, reply: string, tools: Array<{ callId: string; preview: Record<string, unknown> }> = []): SessionEvent[] {
  return [
    event(`${prefix}-user`, runId, "user_message", { content: user }),
    ...tools.flatMap(({ callId, preview }) => [
      event(`${prefix}-call-${callId}`, runId, "tool_call", { id: callId, name: "read_file", arguments: {} }),
      event(`${prefix}-result-${callId}`, runId, "tool_result", { toolCallId: callId, toolName: "read_file", ok: true, status: "completed", summary: "ok", uiPreview: preview }),
    ]),
    event(`${prefix}-assistant`, runId, "assistant_message", { content: reply, stopReason: "stop" }),
  ];
}

function durableOf(events: SessionEvent[]): DurableTranscript {
  const record: SessionRecord = {
    meta: { schemaVersion: 2, id: SESSION, title: "Transcript", createdAt: TIME, updatedAt: TIME, agentRunCount: 0 },
    events, messageBlocks: createMessageBlocks(events), contextSnapshot: null,
  } as SessionRecord;
  const projected = projectChatWindow(recordProjectionFixture(record), "/tmp/workspace");
  return { blocks: projected.messageBlocks, events: projected.events };
}

/** 与 App 的 refreshStreamingBlocks 一致：任务快照的 user 块在前，其余由 streamingStateToBlocks 产出。 */
function liveOf(runId: string | null, state: StreamingState, options: { userBlock?: MessageBlock; recovered?: boolean; blockRunId?: string } = {}): LiveTranscript {
  const blocks = streamingStateToBlocks(state, options.blockRunId ?? runId ?? undefined);
  return { blocks: options.userBlock ? [options.userBlock, ...blocks] : blocks, runId, recovered: options.recovered === true };
}

function userBlock(runId: string, content: string): MessageBlock {
  return { kind: "user", id: `turn:${runId}:user:0`, runId, content, createdAt: TIME };
}

function streaming(text: string, tools: Array<{ callId: string; preview: Record<string, unknown>; finished?: boolean }> = []): StreamingState {
  const state = createEmptyStreamingState();
  for (const tool of tools) {
    state.segments.push({ type: "tool", toolCallId: tool.callId });
    state.activeTools.set(tool.callId, { toolName: "read_file", preview: tool.preview as never, finished: tool.finished ?? true });
  }
  if (text) state.segments.push({ type: "text", text });
  return state;
}

const readPreview = (file: string) => ({ kind: "read", filePath: file, displayText: `Read ${file}` });
const todoPreview = (revision: number) => ({ kind: "todo", todos: [{ id: "t1", content: "plan", status: "in_progress" }], totalCount: 1, completedCount: 0, revision, displayText: "1 todo" });

const compare = (durable: DurableTranscript, live: LiveTranscript, local: LocalTranscript = NO_LOCAL): MessageBlock[] => mergeTranscript(durable, live, local);

const keys = (blocks: MessageBlock[]) => blocks.map((block) => `${block.kind}:${block.renderKey ?? block.id}`);

describe("mergeTranscript", () => {
  it("hands a finished turn from live to durable (app-streaming-user-message handoff)", () => {
    const runId = "run-handoff";
    const finished = durableOf(turnEvents(runId, "evt-handoff", "handoff prompt", "handoff reply"));
    const live = liveOf(runId, streaming("handoff reply"), { userBlock: userBlock(runId, "handoff prompt") });

    // 流式中：durable 尚无该 run → 只显示 live。
    expect(keys(compare(durableOf([]), live))).toEqual([`user:turn:${runId}:user:0`, `assistant:turn:${runId}:assistant:0`]);
    // durable 已写入、live 仍在：durable 中同一 run 的块隐藏，live 不重复。
    expect(keys(compare(finished, live))).toEqual([`user:turn:${runId}:user:0`, `assistant:turn:${runId}:assistant:0`]);
    // run 完成后 live 清空：同一 renderKey 由 durable 接手。
    expect(keys(compare(finished, liveOf(null, createEmptyStreamingState())))).toEqual([`user:turn:${runId}:user:0`, `assistant:turn:${runId}:assistant:0`]);
  });

  it("hydrates a recovered task without duplicating its persisted user (app-message-queue)", () => {
    const runId = "recovered-run";
    const durable = durableOf([event("durable-user", runId, "user_message", { content: "reload active task input" })]);
    const live = liveOf(runId, createEmptyStreamingState(), { userBlock: userBlock(runId, "reload active task input"), recovered: true });
    const merged = compare(durable, live);
    expect(merged.filter((block) => block.kind === "user")).toHaveLength(1);
    expect(merged[0]).toMatchObject({ kind: "user", id: expect.not.stringMatching(/^turn:/) });
  });

  it("keeps background runs of other sessions apart (session-background-runs fixture)", () => {
    // 前一个 run 已完成并写入 durable；新 run 在流式中，进度和工具块只来自 live。
    const done = turnEvents("run-a1", "v2-a1", "第一轮", "A 后台任务已完成，共 2 次进度更新。");
    const live = liveOf("run-a2", streaming("后台进度 2。", [{ callId: "read-1", preview: readPreview("file-1.md") }, { callId: "read-2", preview: readPreview("file-2.md") }]),
      { userBlock: userBlock("run-a2", "第二轮") });
    const merged = compare(durableOf(done), live);
    expect(merged.map((block) => block.runId)).toEqual(["run-a1", "run-a1", "run-a2", "run-a2", "run-a2", "run-a2"]);
    // 第二轮 durable 已到但 live 未清：第二轮的 durable 块全部隐藏。
    const both = durableOf([...done, ...turnEvents("run-a2", "v2-a2", "第二轮", "A 后台任务已完成，共 2 次进度更新。", [{ callId: "read-1", preview: readPreview("file-1.md") }])]);
    expect(compare(both, live).filter((block) => block.runId === "run-a2")).toEqual(live.blocks);
  });

  it("keeps durable content of a recovered run and hides only tool blocks live already has", () => {
    const runId = "run-recover";
    const durable = durableOf(turnEvents(runId, "evt-r", "question", "partial answer", [
      { callId: "c1", preview: readPreview("a.md") },
      { callId: "c2", preview: readPreview("b.md") },
    ]));
    const live = liveOf(runId, streaming("continued answer", [{ callId: "c2", preview: readPreview("b.md"), finished: false }]), { recovered: true });
    // 实时底稿起的 live 正文序号从 0 重新数，与 durable 同一 run 的 renderKey 撞上时换成 `:live`。
    const merged = mergeTranscript(durable, live, NO_LOCAL);
    expect(keys(merged)).toEqual([
      `user:turn:${runId}:user:0`, `read:turn:${runId}:tool:c1`, `assistant:turn:${runId}:assistant:0`,
      `read:turn:${runId}:tool:c2`, `assistant:turn:${runId}:assistant:0:live`,
    ]);
    expect(new Set(keys(merged)).size).toBe(merged.length);
  });

  it("reattaches observed thinking timing to its settled block without mutating durable facts or timing other runs", () => {
    const thought = (runId: string): Extract<MessageBlock, { kind: "thinking" }> => ({ kind: "thinking", id: `turn:${runId}:thinking:0`, runId, title: "Thinking", content: "same thought", createdAt: TIME, collapsedByDefault: false, status: "completed" });
    const settled = Object.freeze(thought("run")), old = Object.freeze(thought("old"));
    const observed = { ...settled, startedAtMs: 1000, durationMs: 3000 };
    const durable = { blocks: Object.freeze([old, settled]), events: [] };
    const live = { blocks: [observed], runId: "run", recovered: true };
    const merged = mergeTranscript(durable, live, NO_LOCAL);
    expect(merged).toEqual([old, observed]);
    expect(merged).not.toBe(durable.blocks);
    expect(merged[0]).toBe(old);
    expect(merged[1]).not.toBe(settled);
    expect(merged[1]).not.toBe(observed);
    expect(mergeTranscript(durable, live, NO_LOCAL)).toEqual(merged);
    expect(settled.durationMs).toBeUndefined();
    expect(old.durationMs).toBeUndefined();
    expect(mergeTranscript(durable, { ...live, blocks: [settled] }, NO_LOCAL)).toEqual([old, settled]);
    expect(mergeTranscript(durable, { ...live, blocks: [], runId: null }, NO_LOCAL)).toEqual([old, settled]);
  });

  it("does not hide a durable todo for a recovered run (only `:tool:` ids are matched against live)", () => {
    const runId = "run-todo";
    // 测试用 projection fixture 按工具名投影，todo 会变成 read；这里直接用 createMessageBlocks 产出 durable todo。
    const events = turnEvents(runId, "evt-t", "question", "answer", [{ callId: "todo-1", preview: todoPreview(1) }]);
    const durable: DurableTranscript = { blocks: createMessageBlocks(events), events };
    expect(durable.blocks?.find((block) => block.kind === "todo")?.renderKey).toBe(`turn:${runId}:todo`);
    const live = liveOf(runId, streaming("", [{ callId: "todo-2", preview: todoPreview(2) }]), { recovered: true });
    const merged = compare(durable, live);
    expect(merged.filter((block) => block.kind === "todo")).toHaveLength(2);
  });

  it("falls back to events when the record has no blocks, excluding the streaming run", () => {
    const events = [...turnEvents("run-old", "e-old", "old", "old reply"), ...turnEvents("run-new", "e-new", "new", "new reply")];
    const live = liveOf("run-new", streaming("new reply"));
    const merged = compare({ blocks: [], events: durableOf(events).events }, live);
    expect(merged.map((block) => block.runId)).toEqual(["run-old", "run-old", "run-new"]);
    compare({ blocks: undefined, events: durableOf(events).events }, liveOf(null, createEmptyStreamingState()));
    // 恢复的 run 不按流式处理：events 里该 run 的内容保留；live 里同样内容的正文已定稿，不再重复显示。
    const recovered = mergeTranscript({ blocks: [], events: durableOf(events).events }, liveOf("run-new", streaming("new reply"), { recovered: true }), NO_LOCAL);
    expect(recovered.map((block) => block.runId)).toEqual(["run-old", "run-old", "run-new", "run-new"]);
    expect(recovered.filter((block) => block.kind === "assistant").map((block) => (block as { content: string }).content)).toEqual(["old reply", "new reply"]);
  });

  it("drops a live user block whose identity durable already has, keeping the durable one", () => {
    const runId = "run-dup";
    const durable = durableOf(turnEvents(runId, "evt-dup", "same", "reply"));
    // live.runId 已切到下一个 run，但旧 run 的 user 块还在 live 里：按 renderKey 去重。
    const live = liveOf("run-next", streaming("next"), { userBlock: userBlock(runId, "same"), blockRunId: "run-next" });
    const merged = compare(durable, live);
    expect(merged.filter((block) => block.kind === "user")).toHaveLength(1);
  });

  it("keeps steer and workspace-preparation blocks the same way after the run completes", () => {
    const runId = "run-steer";
    const state = createEmptyStreamingState();
    state.segments.push(
      { type: "workspace_preparation", agentRunId: runId },
      { type: "text", text: "before steer" },
      { type: "user_message", block: { kind: "user", id: `turn:${runId}:steer:m-1`, runId, content: "steer now", createdAt: TIME } },
      { type: "compaction", agentRunId: runId },
      { type: "text", text: "after steer" },
    );
    state.activeWorkspacePreparations.set(runId, { kind: "workspace_preparation", id: `turn:${runId}:workspace-preparation:0`, runId, status: "completed", sourceWorkspaceRoot: "/w", baseBranch: "main", createdAt: TIME });
    state.activeCompactions.set(runId, createCompactionBlock({ agentRunId: runId, status: "completed" }));
    const durable = durableOf([...turnEvents("run-prev", "p", "prev", "prev reply"), ...turnEvents(runId, "s", "start", "after steer")]);

    // run 进行中 / 刚完成但 live 尚未清空（runId 已置空）/ 恢复后。
    compare(durable, liveOf(runId, state, { userBlock: userBlock(runId, "start") }));
    const lingering = compare(durable, liveOf(null, state, { userBlock: userBlock(runId, "start"), blockRunId: runId }));
    expect(lingering.filter((block) => block.kind === "user")).toHaveLength(3);
    const recovered = mergeTranscript(durable, liveOf(runId, state, { userBlock: userBlock(runId, "start"), recovered: true }), NO_LOCAL);
    const replies = recovered.filter((block) => block.kind === "assistant" && block.runId === runId).map((block) => (block as { content: string }).content);
    // 夹具里两段 live 正文都还在；durable 已定稿的「after steer」只显示一次。
    expect(replies.filter((content) => content === "after steer")).toHaveLength(1);
    expect(replies).toContain("before steer");
    expect(recovered.filter((block) => block.kind === "user" && block.runId === runId)).toHaveLength(2);
    compare(durable, liveOf(null, createEmptyStreamingState()));
  });

  it("appends a compaction failure only when idle", () => {
    const failure = createCompactionBlock({ agentRunId: "compact-task", status: "failed" });
    const durable = durableOf(turnEvents("run-b", "b", "go", "started"));
    const idle = compare(durable, liveOf(null, createEmptyStreamingState()), { compactionFailure: failure, isStreaming: false });
    expect(idle.at(-1)).toBe(failure);
    const busy = compare(durable, liveOf("run-c", streaming("x")), { compactionFailure: failure, isStreaming: true });
    expect(busy).not.toContain(failure);
  });
});

// 窗口必改 02：流式一轮的 live 用户块没有正文时，保留这一轮已落盘的用户块；两边都有时只留一份。
describe("mergeTranscript keeps the persisted letter when live has no body", () => {
  const durable = () => durableOf(turnEvents("run-l", "l", "来信正文", "收到"));
  const userBodies = (blocks: MessageBlock[]) => blocks.filter((block) => block.kind === "user").map((block) => (block as { content: string }).content);

  it("streaming with an empty live user block shows the persisted body exactly once", () => {
    const merged = mergeTranscript(durable(), liveOf("run-l", streaming("正在回复"), { userBlock: userBlock("run-l", "") }), NO_LOCAL);
    expect(userBodies(merged)).toEqual(["来信正文"]);
    expect(merged.filter((block) => block.kind === "assistant" && block.runId === "run-l")).toHaveLength(1);
  });

  it("streaming with no live user block at all keeps the persisted one", () => {
    expect(userBodies(mergeTranscript(durable(), liveOf("run-l", streaming("正在回复")), NO_LOCAL))).toEqual(["来信正文"]);
  });

  it("a live user block with a body still replaces the persisted one (same-run dedupe unchanged)", () => {
    const merged = mergeTranscript(durable(), liveOf("run-l", streaming("正在回复"), { userBlock: userBlock("run-l", "来信正文") }), NO_LOCAL);
    expect(userBodies(merged)).toEqual(["来信正文"]);
  });

  it("an empty live user block with no persisted one is left as is", () => {
    const merged = mergeTranscript(durableOf(turnEvents("run-p", "p", "之前", "ok")), liveOf("run-l", streaming("x"), { userBlock: userBlock("run-l", "") }), NO_LOCAL);
    expect(userBodies(merged)).toEqual(["之前", ""]);
  });
});
