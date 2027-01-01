import { createEmptyStreamingState, createLiveRunStore } from "@actspace/client/live";
import { syntheticSessionEvents } from "@actspace/session-journal/testing";
import { expect, it, vi } from "vitest";
import { selectTranscriptStructure } from "../session/live-runs/transcript-tail";

// 一轮里的工具调用和结果各占一条。先投影一次，再数追加同一段文字时读了多少次工具状态。
it.each([1_000, 10_000])("Space 一轮 %i 条事件后追加文字不再查工具或重建消息结构", count => {
  const state = createEmptyStreamingState();
  const store = createLiveRunStore();
  const ids = { sessionId: "s", agentRunId: "run" };
  const tools = (count - 8) / 2;
  const events = syntheticSessionEvents(count, { toolCallsPerTurn: tools, textLength: 1 });
  for (const event of events) {
    if (event.type !== "tool/result") continue;
    const { callId } = event.data as { callId: string };
    state.activeTools.set(callId, { toolName: "read_file", finished: true, terminalStatus: "completed" });
    state.segments.push({ type: "tool", toolCallId: callId });
  }
  expect(state.activeTools.size).toBe(tools);
  store.start({ ...ids, state, userBlock: null, aborting: false });
  const reads = vi.spyOn(state.activeTools, "get");
  const select = selectTranscriptStructure(null);
  const append = () => {
    store.applyStreamEvent({ ...ids, type: "assistant_text_delta", turnId: "t", llmCallId: "l", messageId: "m", delta: "甲" }, () => undefined);
    return select(store.view(ids.sessionId));
  };
  const initial = append();
  expect(reads).toHaveBeenCalledTimes(tools);
  reads.mockClear();
  for (let i = 0; i < 30; i++) expect(append()).toBe(initial);
  expect(reads).not.toHaveBeenCalled();
  expect(store.view(ids.sessionId).tailBlock?.content).toBe("甲".repeat(31));
});
