import { expect, it, vi } from "vitest";
import { createEmptyStreamingState, createLiveRunStore, streamingStateToBlocks, type StreamEvent } from "../live";

const ids = { sessionId: "s", agentRunId: "run", turnId: "t", llmCallId: "c" };
function fixture() {
  const store = createLiveRunStore();
  const state = createEmptyStreamingState();
  store.start({ ...ids, state, userBlock: null, aborting: false });
  const send = (event: StreamEvent) => store.applyStreamEvent(event, () => undefined);
  const append = (delta: string, messageId = "m") => send({ ...ids, messageId, type: "assistant_text_delta", delta });
  return { append, send, state, store, view: () => store.view("s") };
}

it.each([10, 2000])("reuses previous steps during text and thinking after %i tools", (size) => {
  const { state, send, append, view } = fixture();
  for (let i = 0; i < size; i++) {
    state.activeTools.set(String(i), { toolName: "read", finished: true, terminalStatus: "completed" });
    state.segments.push({ type: "tool", toolCallId: String(i) });
  }
  const reads = vi.spyOn(state.activeTools, "get");
  for (const type of ["assistant_thinking_delta", "assistant_text_delta"] as const) {
    const add = () => send({ ...ids, type, messageId: type, delta: "甲" });
    add();
    const old = view();
    expect(reads).toHaveBeenCalledTimes(size);
    reads.mockClear();
    for (let i = 0; i < 30; i++) { add(); view(); }
    expect(reads).not.toHaveBeenCalled();
    expect(old.blocks.at(-1)).toMatchObject({ content: "甲" });
    expect(view().blocks[0]).toBe(old.blocks[0]);
    expect(view().blocks.at(-1)).toMatchObject({ content: "甲".repeat(31) });
    reads.mockClear();
  }
  append("下一条", "second");
  expect(view().blocks.at(-1)).toMatchObject({ content: "下一条" });
});

it("invalidates the append cache on tool changes, retry, refresh and run replacement", () => {
  const { store, state, append, send, view } = fixture();
  const tool = { ...ids, toolName: "read", toolCallId: "a" };
  const withoutDates = (blocks: ReturnType<typeof view>["blocks"]) => blocks.map(({ createdAt, ...block }) => block);
  const verify = () => expect(withoutDates(view().blocks)).toEqual(withoutDates(streamingStateToBlocks(state, "run")));
  send({ ...tool, type: "tool_started", argsPreview: "" });
  append("第一行");
  const old = view();
  append("和第二行");
  verify();
  send({ ...tool, type: "tool_finished", resultEventId: "r", isError: false });
  append("完成");
  verify();
  expect(old.blocks[0]).toMatchObject({ status: "running" });
  send({ ...ids, type: "llm_retry", attempt: 2, maxAttempts: 3, turnIndex: 0, failedLlmCallId: "c", reason: "retry" });
  verify();
  append("新尝试");
  verify();
  store.refresh("s");
  append("继续");
  verify();
  store.end("s");
  store.start({ ...ids, state: createEmptyStreamingState(), userBlock: null, aborting: false });
  append("新一轮");
  expect(view().blocks).toHaveLength(1);
});
