import { describe, expect, it } from "vitest";
import { createCoreCodecRegistry, createSessionHeader, SessionJournal, type SessionEventEnvelopeV1 } from "@actspace/session-journal";
import { syntheticSessionEvents } from "@actspace/session-journal/testing";
import { planSessionRecovery } from "@actspace/session-persistence";
import type { RuntimeJsonValue, RuntimeToolView } from "@actspace/shared/runtime-v2";
import { SessionReadModel } from "./durable-session.js";

it.each(["not-started", "outcome-unknown"] as const)("keeps %s distinct on recovery commit and replay", outcome => {
  const registry = createCoreCodecRegistry();
  const header = createSessionHeader({ sessionId: "recovery", createdAt: "2026-12-13T00:00:00Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "2", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });
  const journal = new SessionJournal({ registry });
  const append = (type: string, data: RuntimeJsonValue) => journal.append({ type, eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data, surface: null });
  const ask = (callId: string, requestId: string) => append("permission/asked", {
    schemaVersion: 1, requestId, callId, agentRunId: "run", agentId: "main", sessionId: header.sessionId,
    pluginId: "shell", toolName: "bash", definitionDigest: "d", normalizedArgsDigest: "args",
    requestedAt: header.createdAt, expiresAt: "2026-12-13T00:02:00Z", reasons: ["command"],
    resources: [], grantSuggestions: [], supportedLifetimes: ["once"],
  });
  append("turn/start", { turnId: "t" });
  append("step/start", { turnId: "t", stepId: "s" });
  append("tool/call", { callId: "c", name: "bash", args: { command: "pwd" } });
  if (outcome === "outcome-unknown") append("tool-workflow/run-start", { callId: "c" });
  else ask("c", "old");
  const live = new SessionReadModel(header, registry).replay(journal.events);
  const plan = planSessionRecovery(journal.events)!;
  for (const event of journal.appendMany(plan.candidates)) live.apply(event);
  const tool = live.snapshot().tools[0];
  expect(tool).toMatchObject({ state: outcome, phase: null, durationMs: null,
    summary: outcome === "not-started" ? "未执行" : "已开始，结果未知",
    failure: outcome === "not-started" ? null : { outcomeUnknown: true, message: "已开始，结果未知" } });
  if (outcome === "not-started") {
    // A service restart voids the old approval. A new approval for the same command only settles the new call.
    expect(journal.events.at(-1)).toMatchObject({ type: "permission/decided",
      data: { requestId: "old", kind: "deny", code: "aborted", reason: "服务重启，审批已作废" } });
    live.apply(append("turn/start", { turnId: "t2" }));
    live.apply(append("step/start", { turnId: "t2", stepId: "s2" }));
    live.apply(append("tool/call", { callId: "next", name: "bash", args: { command: "pwd" } }));
    live.apply(ask("next", "new"));
    live.apply(append("permission/decided", { requestId: "new", kind: "once", decidedAt: new Date().toISOString() }));
    live.apply(append("tool-workflow/run-start", { callId: "next" }));
    live.apply(append("tool/result", { callId: "next", name: "bash", status: "completed" }));
    expect(live.snapshot().tools).toMatchObject([tool, { callId: "next", state: "completed" }]);
  }
  expect(new SessionReadModel(header, registry).replay(journal.events).snapshot()).toEqual(live.snapshot());
});

it("projects the latest owner incrementally, restores base on null, and retains immutable Space identity", () => {
  const registry = createCoreCodecRegistry();
  const space = { spaceId: "spc_test", role: "worker" as const };
  const header = createSessionHeader({ sessionId: "owner", createdAt: "2026-12-04T00:00:00Z", lineage: null, space, createdWith: { profileId: "test", runtimeContractVersion: "2", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });
  const journal = new SessionJournal({ registry });
  const live = new SessionReadModel(header, registry);
  expect(live.snapshot().ownerAgentId).toBeUndefined();
  for (const ownerAgentId of ["agt_one", "agt_two", null]) {
    live.apply(journal.append({ type: "session/agent-set", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { ownerAgentId }, surface: null }));
    expect(live.snapshot().ownerAgentId).toBe(ownerAgentId ?? undefined);
    expect(new SessionReadModel(header, registry).replay(journal.events).snapshot()).toEqual(live.snapshot());
    expect(live.snapshot().space).toEqual(space);
  }
});

describe("durable usage summary", () => {
  it("keeps the live contextEstimate identical to a cold replay", () => {
    const codecs = createCoreCodecRegistry();
    const header = createSessionHeader({ sessionId: "context", createdAt: "2026-09-07T00:00:00Z", lineage: null, createdWith: { profileId: "fixture", runtimeContractVersion: "1", manifestDigest: "fixture", plugins: [], codecSetDigest: codecs.digest } });
    const journal = new SessionJournal({ registry: codecs });
    const append = (type: string, data: RuntimeJsonValue) => journal.append({ type, eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data, surface: null });
    append("turn/start", { turnId: "t" });
    append("step/start", { turnId: "t", stepId: "s" });
    journal.append({ type: "user/message", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { messageId: "u", content: "hello" }, surface: { kind: "append" } });
    append("request/header", { requestId: "r", turnId: "t", stepId: "s", contextWindow: 1000 });
    append("request/system-prompt", { requestId: "r", turnId: "t", stepId: "s", digest: "p", sections: [{ owner: "actspace.context-system", id: "core", order: 0, content: "be helpful" }], modelFacts: [], contributorProvenance: [] });
    append("request/tools", { requestId: "r", turnId: "t", stepId: "s", digest: "t", tools: [{ name: "read", description: "read a file", inputSchema: {} }] });
    append("request/context", { requestId: "r", turnId: "t", stepId: "s", snapshot: { schemaVersion: 3 } });
    for (let i = 0; i < 10; i++) append("assistant/chunk", { requestId: "r", messageId: "a", chunkIndex: i, chunk: { type: "text-delta", text: "hello" } });
    journal.append({ type: "assistant/message", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { messageId: "a", requestId: "r", content: "final" }, surface: { kind: "append" } });
    const live = new SessionReadModel(header, codecs);
    for (const [index, event] of journal.events.entries()) {
      live.apply(event);
      const cold = new SessionReadModel(header, codecs).replay(journal.events.slice(0, index + 1));
      expect(live.projections.value(header.sessionId, "contextEstimate")).toEqual(cold.projections.value(header.sessionId, "contextEstimate"));
    }
    expect(live.projections.value(header.sessionId, "contextEstimate")).toMatchObject({ contextWindow: 1000, requestId: "r", buckets: { systemPrompt: expect.any(Number), tools: expect.any(Number), conversation: expect.any(Number) } });
  });

  it("pushes contextEstimate only when the estimate changes, frozen and shared instead of copied", () => {
    const codecs = createCoreCodecRegistry();
    const header = createSessionHeader({ sessionId: "context-changes", createdAt: "2026-09-07T00:00:00Z", lineage: null, createdWith: { profileId: "fixture", runtimeContractVersion: "1", manifestDigest: "fixture", plugins: [], codecSetDigest: codecs.digest } });
    const journal = new SessionJournal({ registry: codecs });
    const model = new SessionReadModel(header, codecs);
    const append = (type: string, data: RuntimeJsonValue) => model.apply(journal.append({ type, eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data, surface: null }));
    expect(Object.keys(append("turn/start", { turnId: "t" })?.values ?? {})).not.toContain("contextEstimate");
    expect(Object.keys(append("step/start", { turnId: "t", stepId: "s" })?.values ?? {})).not.toContain("contextEstimate");
    const header1 = append("request/header", { requestId: "r", turnId: "t", stepId: "s", contextWindow: 1000 });
    const pushed = header1?.values.contextEstimate as Record<string, unknown>;
    expect(pushed).toMatchObject({ requestId: "r", contextWindow: 1000 });
    expect(Object.isFrozen(pushed)).toBe(true);
    expect(Object.keys(append("request/context", { requestId: "r", turnId: "t", stepId: "s", snapshot: { schemaVersion: 3 } })?.values ?? {})).not.toContain("contextEstimate");
    for (let i = 0; i < 5; i++) expect(Object.keys(append("assistant/chunk", { requestId: "r", messageId: "a", chunkIndex: i, content: "x" })?.values ?? {})).not.toContain("contextEstimate");
    expect((model.projections.value(header.sessionId, "contextEstimate") as Record<string, unknown>).throughJournalSeq).toBe(pushed.throughJournalSeq);
  });

  it("counts terminal copies once and distinguishes historical zero from a verified free request", () => {
    const registry = createCoreCodecRegistry();
    const header = createSessionHeader({ sessionId: "usage", createdAt: "2026-09-07T00:00:00Z", lineage: null, createdWith: { profileId: "fixture", runtimeContractVersion: "1", manifestDigest: "fixture", plugins: [], codecSetDigest: registry.digest } });
    const journal = new SessionJournal({ registry });
    const append = (type: string, data: RuntimeJsonValue) => journal.append({ type, eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data, surface: null });
    const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 0, reasoningTokens: 10, cost: 0, costCurrency: "USD" };
    append("turn/start", { turnId: "t" }); append("step/start", { turnId: "t", stepId: "s" });
    append("request/header", { requestId: "r", turnId: "t", stepId: "s" });
    append("request/context", { requestId: "r", turnId: "t", stepId: "s", messages: [] });
    append("assistant/message", { messageId: "a", requestId: "r", content: "done", usage });
    append("step/end", { turnId: "t", stepId: "s", status: "completed", usage });
    const snapshot = () => new SessionReadModel(header, registry).replay(journal.events).snapshot();
    expect(snapshot().usage).toMatchObject({ inputTokens: 100, outputTokens: 20, totalTokens: 170, costUsd: null });
    append("step/start", { turnId: "t", stepId: "s2" });
    append("request/header", { requestId: "r2", turnId: "t", stepId: "s2" });
    append("request/context", { requestId: "r2", turnId: "t", stepId: "s2", messages: [] });
    append("assistant/message", { messageId: "a2", requestId: "r2", content: "free", usage: { ...usage, costProvenance: { version: 1, basis: "estimated", reason: null, pricingSnapshot: null } } });
    expect(snapshot().usage).toMatchObject({ totalTokens: 340, costUsd: 0 });
  });
});

describe("Agent mode recovery", () => {
  it("keeps a legacy Chat Session in Chat despite an internal agent turn mode", () => {
    const registry = createCoreCodecRegistry();
    const header = createSessionHeader({ sessionId: "legacy-chat", createdAt: "2026-09-07T00:00:00Z", lineage: null, createdWith: { profileId: "fixture", presetId: "actspace.chat", runtimeContractVersion: "1", manifestDigest: "fixture", plugins: [], codecSetDigest: registry.digest } });
    const journal = new SessionJournal({ registry });
    journal.append({ type: "turn/start", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { turnId: "legacy", mode: "agent" }, surface: null });
    expect(new SessionReadModel(header, registry).replay(journal.events).snapshot()).toMatchObject({ agentFormId: "actspace.main", agentMode: "chat", agentModeRevision: 0 });
  });

  it("replays a mode event and keeps it in the cold snapshot", () => {
    const registry = createCoreCodecRegistry();
    const header = createSessionHeader({ sessionId: "mode", createdAt: "2026-09-07T00:00:00Z", cwd: "/workspace", lineage: null, createdWith: { profileId: "fixture", presetId: "actspace.main", initialAgentMode: "chat", runtimeContractVersion: "1", manifestDigest: "fixture", plugins: [], codecSetDigest: registry.digest } });
    const journal = new SessionJournal({ registry });
    journal.append({ type: "agent/mode-set", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { mode: "plan", revision: 1 }, surface: null });
    expect(new SessionReadModel(header, registry).replay(journal.events).snapshot()).toMatchObject({ agentMode: "plan", agentModeRevision: 1 });
  });
});

// 回放（`replay`、`replayTail`）把一串事件一次折叠完，实时追加（`apply`）一条一条折叠。两条路要得到同样的状态。
describe("replaying events in one pass", () => {
  const registry = createCoreCodecRegistry();
  const header = createSessionHeader({ sessionId: "one-pass", createdAt: "2026-11-07T00:00:00.000Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "2", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });
  const id = header.sessionId;
  const replayed = (events: readonly SessionEventEnvelopeV1[]) => new SessionReadModel(header, registry).replay(events);
  const stepped = (events: readonly SessionEventEnvelopeV1[], from = new SessionReadModel(header, registry)) => { for (const event of events) from.apply(event); return from; };
  const restored = (from: SessionReadModel) => { const model = new SessionReadModel(header, registry); model.projections.restore(id, from.projections.checkpoint(id)); return model; };
  /** 快照是各投影的视图，检查点是它们的内部状态：两样都比。 */
  const state = (model: SessionReadModel) => ({ snapshot: model.snapshot(), checkpoint: model.projections.checkpoint(id) });

  it.each([
    ["two tool calls a turn, compacted every 20 turns", 600, {}],
    ["seven tool calls a turn, compacted every 3 turns", 500, { toolCallsPerTurn: 7, compactEvery: 3 }],
    ["thirty tool calls a turn, never compacted", 400, { toolCallsPerTurn: 30, compactEvery: 0 }],
    ["no tool calls", 200, { toolCallsPerTurn: 0 }],
  ] as const)("gives the state that applying them one at a time gives: %s", (_name, count, options) => {
    const events = syntheticSessionEvents(count, options);
    const live = state(stepped(events));
    expect(state(replayed(events))).toEqual(live);
    expect(live.snapshot.tools).toHaveLength(events.filter(event => event.type === "tool/call").length);
    // 从任何一个检查点接着回放剩下的事件也一样，包括断在一次压缩中间的检查点。
    for (let split = 0; split <= events.length; split += 37) {
      const tail = restored(replayed(events.slice(0, split)));
      tail.projections.replayTail(id, events.slice(split));
      expect(state(tail), `tail from seq ${split}`).toEqual(live);
    }
  });

  // 合法的日志里调用 id 不重复、结果跟在调用后面、时间不倒退。读模型也要折叠不合法的日志（损坏的会话照样能浏览），
  // 所以这里直接造事件：重复的调用 id、没有调用的结果、倒退的时间、排序时算作相等的 id、脱敏后撞到一起的 id。
  const envelope = (seq: number, type: string, time: string, data: RuntimeJsonValue): SessionEventEnvelopeV1 => ({
    recordKind: "event", seq, type, eventVersion: 1, criticality: "required", time, source: { ownerPluginId: "@actspace/core" }, data, surface: null,
    provenance: { sourceEventSeqs: [], contributorIds: [], runtimeSelectionSeq: null },
  });
  // "a" 和 "a\u200b"：`localeCompare` 算相等的两个不同的 id。"b" 和 "B"：按 `localeCompare` 和按码点排出来的先后相反。
  // 两个 241 字的 id 截断后相同，两个像密钥的 id 脱敏后相同：日志里是两次调用，投影里是同一行。
  const IDS = ["c0", "c1", "c2", "c3", "a", "a\u200b", "b", "B", "call-10", "call-2", `${"x".repeat(240)}1`, `${"x".repeat(240)}2`, "key-aaaaaaaa", "key-bbbbbbbb"];
  const TIMES = ["2026-03-01T00:00:00.000Z", "2026-03-01T00:00:00Z", "2026-03-01T00:00:05.000Z", "2026-02-28T23:59:59.000Z", "2026-03-01T00:00:00.000+00:00"];
  function irregularToolEvents(seed: number, count: number, fromSeq = 0): SessionEventEnvelopeV1[] {
    let value = seed;
    const random = () => { value = (value * 1_664_525 + 1_013_904_223) >>> 0; return value / 2 ** 32; };
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    return Array.from({ length: count }, (_unused, index) => {
      const seq = fromSeq + index;
      const callId = pick(IDS);
      const time = pick(TIMES);
      const roll = random();
      if (roll < 0.35) return envelope(seq, "tool/call", time, { callId, name: pick(["bash", "read_file"]), args: { path: `file-${seq}` }, ...(random() < 0.5 ? { turnId: "t", stepId: "s" } : {}) });
      if (roll < 0.6) return envelope(seq, "tool/result", time, {
        callId, name: "bash", status: pick(["completed", "failed", "denied", "aborted", "outcome-unknown", "something-else"]),
        ...(random() < 0.5 ? { summary: `summary ${seq}`, modelOutput: [{ type: "text", text: `output ${seq}` }], detail: [{ label: "exit", value: seq }] } : {}),
        ...(random() < 0.3 ? { failure: { code: "E_FIXTURE", message: `failure ${seq}` } } : {}),
        ...(random() < 0.3 ? { approvalMode: pick(["auto", "manual", "session"]), approvalReason: `reason ${seq}` } : {}),
      });
      if (roll < 0.75) return envelope(seq, pick(["tool-workflow/run-start", "tool-workflow/agent-start", "tool/code-dispatch-start"]), time, { callId });
      if (roll < 0.85) return envelope(seq, "tool/recovery-outcome", time, { callId, outcome: pick(["not-started", "outcome-unknown", "something-else"]), content: "recovered" });
      // 带调用 id、但不改工具状态的事件；再就是没有可用调用 id 的事件。
      if (roll < 0.93) return envelope(seq, "tool-workflow/run-end", time, { callId });
      return envelope(seq, "tool-workflow/run-start", time, pick<RuntimeJsonValue>([{}, { callId: "" }, { callId: 7 }]));
    });
  }

  it("gives the same tools as one at a time for event orders a valid Journal never holds", () => {
    const seen = { states: new Set<string>(), reordered: 0, tied: 0, collided: 0 };
    for (let seed = 1; seed <= 40; seed += 1) {
      const events = irregularToolEvents(seed, 240);
      const live = state(stepped(events));
      expect(state(replayed(events)), `seed ${seed}`).toEqual(live);
      for (const split of [1, 77, 163, 239]) {
        const tail = restored(replayed(events.slice(0, split)));
        tail.projections.replayTail(id, events.slice(split));
        expect(state(tail), `seed ${seed}, tail from seq ${split}`).toEqual(live);
      }

      // 下面几项只是确认造出来的事件真的走到了要比的那些情况。
      const tools = live.snapshot.tools;
      for (const tool of tools) seen.states.add(`${tool.state}/${tool.phase}`);
      expect(new Set(tools.map(tool => tool.callId)).size).toBe(tools.length);
      // 每个 id 最后一次被调用的先后。投影里的行按开始时间排，和这个先后不一样才说明排序起了作用。
      const calls = events.filter(event => event.type === "tool/call").map(event => (event.data as { callId: string }).callId);
      const lastCalled = [...new Set([...calls].reverse())].reverse();
      const short = new Set(IDS.slice(0, 10));
      if (tools.length < lastCalled.length) seen.collided += 1;
      if (tools.map(tool => tool.callId).filter(callId => short.has(callId)).join() !== lastCalled.filter(callId => short.has(callId)).join()) seen.reordered += 1;
      if (tools.some((tool, index) => index > 0 && tools[index - 1]!.startedAt === tool.startedAt && tools[index - 1]!.callId !== tool.callId && tools[index - 1]!.callId.localeCompare(tool.callId) === 0)) seen.tied += 1;
    }
    // 结束之后又来一条「开始执行」的，阶段会被改回 executing：不合法的顺序，但两条路要折叠出同样的结果。
    const ended = ["aborted", "completed", "denied", "failed", "not-started", "outcome-unknown"];
    expect([...seen.states].sort()).toEqual([...ended.flatMap(ending => [`${ending}/executing`, `${ending}/null`]), "running/executing", "running/queued"]);
    // 40 组里：每一组都有撞到一起的 id、都有要靠排序换位置的行；9 组里有排序时算作相等的两行挨在一起。
    expect(seen.collided).toBe(40);
    expect(seen.reordered).toBe(40);
    expect(seen.tied).toBeGreaterThanOrEqual(5);
  });

  // 按规则折叠出来的工具状态，一个调用 id 只有一行，行按开始时间排好。检查点是从外面交进来的，不一定是这样。
  describe("from a restored state this reducer would not have produced", () => {
    const checkpoint = replayed(irregularToolEvents(7, 60)).projections.checkpoint(id);
    const rows = checkpoint.rows.tools!.state as unknown as RuntimeToolView[];
    const open = (tools: readonly RuntimeToolView[]) => {
      const model = new SessionReadModel(header, registry);
      model.projections.restore(id, { ...checkpoint, rows: { ...checkpoint.rows, tools: { stateVersion: checkpoint.rows.tools!.stateVersion, state: tools as unknown as RuntimeJsonValue } } });
      return model;
    };
    const tailed = (tools: readonly RuntimeToolView[], tail: readonly SessionEventEnvelopeV1[]) => {
      const bulk = open(tools);
      bulk.projections.replayTail(id, tail);
      expect(state(bulk)).toEqual(state(stepped(tail, open(tools))));
      return bulk.snapshot().tools;
    };
    const result = (callId: string) => envelope(60, "tool/result", TIMES[2]!, { callId, name: "bash", status: "completed", summary: "done" });

    it("folds two rows for one call id the way one at a time does", () => {
      // 一条结果把同一个 id 的两行都换掉，一次新调用把两行都删掉：索引里一个 id 只放得下一行，不能悄悄合并。
      expect(rows.length).toBeGreaterThan(3);
      const doubled = [rows[0]!, { ...rows[0]!, summary: "second row" }, ...rows.slice(1)];
      expect(tailed(doubled, [result(rows[0]!.callId)]).filter(tool => tool.callId === rows[0]!.callId).map(tool => tool.summary)).toEqual(["done", "done"]);
      expect(tailed(doubled, [envelope(60, "tool-workflow/run-end", TIMES[0]!, { callId: rows[0]!.callId })])).toHaveLength(rows.length + 1);
      expect(tailed(doubled, irregularToolEvents(11, 40, 60)).filter(tool => tool.callId === rows[0]!.callId).length).toBeLessThan(2);
    });

    it("keeps the order of rows that are not sorted until a tool is called", () => {
      const backwards = [...rows].reverse();
      const order = (tools: readonly RuntimeToolView[]) => tools.map(tool => tool.callId);
      const inStartOrder = (tools: readonly RuntimeToolView[]) => tools.every((tool, index) => index === 0 || tools[index - 1]!.startedAt.localeCompare(tool.startedAt) <= 0);
      expect(inStartOrder(rows)).toBe(true);
      expect(inStartOrder(backwards)).toBe(false);
      // 只有结果、没有新调用：逐条折叠不重排，行留在原来的位置上。
      const updated = tailed(backwards, [result(backwards[1]!.callId)]);
      expect(order(updated)).toEqual(order(backwards));
      expect(updated[1]!.summary).toBe("done");
      // 来了一次新调用：整个列表排一次。
      const called = tailed(backwards, [envelope(60, "tool/call", TIMES[2]!, { callId: "fresh", name: "bash", args: {} }), { ...result(backwards[1]!.callId), seq: 61 }]);
      expect(inStartOrder(called)).toBe(true);
      expect(order(called)).toHaveLength(rows.length + 1);
    });
  });
});

it.each([undefined, "auto", "manual", "session"] as const)("replays tool audit without requiring new fields (%s)", approvalMode => {
  const registry = createCoreCodecRegistry();
  const header = createSessionHeader({ sessionId: "audit", createdAt: "2026-10-18T00:00:00Z", lineage: null, createdWith: { profileId: "fixture", runtimeContractVersion: "1", manifestDigest: "fixture", plugins: [], codecSetDigest: registry.digest } });
  const journal = new SessionJournal({ registry });
  const append = (type: string, data: RuntimeJsonValue) => journal.append({ type, eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data, surface: null });
  append("turn/start", { turnId: "t" });
  append("step/start", { turnId: "t", stepId: "s" });
  append("tool/call", { callId: "c", name: "bash", args: { command: "ls" } });
  append("tool/result", { callId: "c", name: "bash", status: "failed", ...(approvalMode ? { approvalMode, approvalReason: "fixture explanation" } : {}) });
  const tool = new SessionReadModel(header, registry).replay(journal.events).snapshot().tools[0];
  expect(tool?.approvalMode).toBe(approvalMode);
  expect(tool?.approvalReason).toBe(approvalMode ? "fixture explanation" : undefined);
});
