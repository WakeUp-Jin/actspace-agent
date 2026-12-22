import { coreEvent } from "@actspace/shared/runtime-v2";
import { expect, it } from "vitest";
import { createCoreCodecRegistry, SessionJournal, type ToolImageBlock } from "../index.js";

const origin = { name: "computer_use", pluginId: "actspace.computer-use" };
const ids = { turnId: "turn", agentRunId: "run", stepId: "step", requestId: "req" };
function create() {
  const journal = new SessionJournal({ registry: createCoreCodecRegistry() });
  journal.appendMany([
    coreEvent("turn/start", { turnId: ids.turnId, agentRunId: ids.agentRunId, mode: "agent", modeRevision: 0 }),
    coreEvent("step/start", { ...ids, stepIndex: 1 }),
  ]);
  return journal;
}
function capture(callId: string, frameId: string, source = origin, owner = origin) {
  const block: ToolImageBlock = {
    type: "artifact", artifact: { artifactId: callId, mediaType: "image/png", size: 100, sha256: "a".repeat(64) },
    imageHistory: { ...origin, sessionId: "session", frameId, kind: "capture", limit: 3, action: "screenshot", delivery: "not_sent",
      width: 10, height: 10, capturedAt: "2026-12-20T03:00:00.000Z" },
  };
  return [
    coreEvent("tool/call", { ...source, ...ids, callId, args: {} }),
    coreEvent("tool/result", {
      ...owner, callId, status: "completed", summary: "", modelOutput: [block],
      artifacts: [block.artifact], detail: [], failure: null, renderer: null,
    }, { surface: { kind: "append" } }),
  ];
}

it("indexes only matching tool calls, terminal facts and image origins, including on cold replay", () => {
  const journal = create();
  const foreign = { name: "ordinary", pluginId: "foreign" };
  journal.appendMany([
    ...capture("c1", "forged-call", foreign), ...capture("c2", "forged-origin", foreign, foreign),
    ...capture("c3", "valid"), ...capture("c4", "valid"),
  ]);
  for (const current of [journal, new SessionJournal({ registry: createCoreCodecRegistry(), seed: journal.events })]) {
    const stream = current.toolImages.stream("session", origin.pluginId, origin.name)!;
    expect(stream.page(10)?.records.map(record => record.callId)).toEqual(["c3"]);
    expect(stream.get("forged-call")).toBeUndefined();
    expect(stream.get("forged-origin")).toBeUndefined();
    expect(current.toolImages.stream("other", origin.pluginId, origin.name)).toBeUndefined();
  }
});

it("matches only well-formed captures with the indexed owner, call, policy and artifact", () => {
  const journal = create();
  journal.appendMany(capture("c1", "F1"));
  const stream = journal.toolImages.stream("session", origin.pluginId, origin.name)!;
  const original = stream.get("F1")!;
  const { callId, artifact, ...imageHistory } = original;
  const block = { type: "artifact", artifact, imageHistory };
  expect(stream.match(callId, block)).toEqual({ block, original });
  expect(stream.match("other", block)).toBeUndefined();
  expect(stream.match("c1", { ...block, artifact: { ...block.artifact, sha256: "b".repeat(64) } })).toBeUndefined();
  for (const patch of [{ sessionId: "copy" }, { pluginId: "foreign" }, { name: "other" }, { limit: 4 },
    { frameId: "F2" }, { width: 0 }, { kind: "recall" }]) {
    expect(stream.match("c1", { ...block, imageHistory: { ...imageHistory, ...patch } })).toBeUndefined();
  }
});

it("does not publish a partially rejected batch and keeps an exclusive cursor stable under subsequent appends", () => {
  const journal = create();
  const invalid = { ...coreEvent("user/message", { messageId: "invalid", agentRunId: "run", content: "bad" }), surface: { kind: "append" as const }, data: { messageId: "invalid" } };
  expect(() => journal.appendMany([...capture("c1", "F1"), invalid])).toThrow();
  expect(journal.toolImages.stream("session", origin.pluginId, origin.name)).toBeUndefined();
  journal.appendMany([...capture("c1", "F1"), ...capture("c2", "F2"), ...capture("c3", "F3")]);
  const stream = journal.toolImages.stream("session", origin.pluginId, origin.name)!;
  const first = stream.page(2)!;
  expect(first.records.map(record => record.frameId)).toEqual(["F3", "F2"]);
  expect(first.nextCursor).toBe("F2");
  journal.appendMany(capture("c4", "F4"));
  expect(stream.page(2, first.nextCursor)).toEqual({ records: [stream.get("F1")] });
  expect(stream.page(2, "removed")).toBeUndefined();
  expect(stream.page(0)).toBeUndefined();
  expect(stream.page(Number.MAX_SAFE_INTEGER)).toBeUndefined();
});
