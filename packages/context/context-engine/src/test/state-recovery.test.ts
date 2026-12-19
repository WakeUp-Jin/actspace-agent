import { expect, it } from "vitest";
import { SessionJournal, createCoreCodecRegistry, createCompactionTransaction } from "@actspace/session-journal";
import { codecs, SUPPLEMENT_EVENT } from "../codec.js";
import { ContextSupplements, type ContextSession } from "../supplements.js";
import { ContextSourceRegistry } from "../registry.js";
import { ContextEngine } from "../engine.js";

function fixture(seed: SessionJournal["events"] = []): ContextSession {
  const registry = createCoreCodecRegistry(); codecs.forEach(codec => { registry.register(codec); });
  const journal = new SessionJournal({ registry, seed });
  return { header: { sessionId: "s" }, journal, get lastSeq() { return journal.lastSeq; }, append: async value => journal.append(value), flush: async () => {} };
}
const request = { sessionId: "s", turnId: "turn", stepId: "step", requestId: "r", routeId: "r", model: "m", options: {} };
const owners = new Set(["runtime"]);
async function user(session: ContextSession, id: string) {
  return session.append({ type: "user/message", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { messageId: id, content: id }, surface: { kind: "append" } });
}

it("persists versions once, hides removed owners and restores only the latest version after compaction", async () => {
  const session = fixture(); await user(session, "one"); const store = new ContextSupplements(session);
  await store.put({ op: "add", owner: "runtime", id: "state", text: "old", lifetime: "persistent", afterEventSeq: store.tailAnchor() });
  await store.put({ op: "add", owner: "runtime", id: "state", text: "old", lifetime: "persistent", afterEventSeq: store.tailAnchor() });
  await user(session, "two");
  await store.put({ op: "add", owner: "runtime", id: "state", text: "new", lifetime: "persistent", afterEventSeq: store.tailAnchor() });
  expect(session.journal.events.filter(event => event.type === SUPPLEMENT_EVENT)).toHaveLength(2);
  const transaction = createCompactionTransaction({ surface: session.journal.surface, start: 0, end: 2, summary: { kind: "user", messageId: "summary", content: "summary" }, compactionId: "c", contributorIds: [], summaryDigest: "digest", replacedTokens: { conversation: 0, summarizedConversation: 0 }, estimatorVersion: "test" });
  (session.journal as SessionJournal).appendMany(transaction);
  const recovered = fixture(session.journal.events); const restored = new ContextSupplements(recovered);
  await restored.refresh(owners);
  expect(restored.get(request, owners).map(value => value.text)).toEqual(["new"]);
  expect(restored.get(request, new Set())).toEqual([]);
  const seq = recovered.lastSeq; await restored.refresh(owners); expect(recovered.lastSeq).toBe(seq);
  expect(new SessionJournal({ registry: createCoreCodecRegistry(), seed: recovered.journal.events }).validation.accessState).toBe("browse-only");
});

it("does not consume a request slot until prepared, reuses it for retries, and ends Turn slots", async () => {
  const session = fixture(); await user(session, "one"); const store = new ContextSupplements(session);
  await store.put({ op: "add", owner: "runtime", id: "once", text: "once", lifetime: "request", turnId: "turn", afterEventSeq: store.tailAnchor() });
  expect(store.get(request, owners)).toHaveLength(1);
  expect(store.get({ ...request, requestId: "prepare-retry" }, owners)).toHaveLength(1);
  await store.bind(request);
  expect(store.get({ ...request, requestId: "transport-retry" }, owners)).toHaveLength(1);
  expect(store.get({ ...request, stepId: "next-step" }, owners)).toHaveLength(0);
  expect(store.get({ ...request, turnId: "next-turn" }, owners)).toHaveLength(0);
  await store.remove("runtime", "once"); const seq = session.lastSeq; await store.remove("runtime", "once"); expect(session.lastSeq).toBe(seq);
});

it("drops a completed Turn's Skill attachment when its user message is compacted", async () => {
  const session = fixture();
  const source = { ownerPluginId: "@actspace/core" };
  await session.append({ type: "turn/start", eventVersion: 1, source, data: { turnId: "turn" }, surface: null });
  const input = await user(session, "one");
  const store = new ContextSupplements(session);
  const owner = "actspace.context-skills";
  const owners = new Set([owner]);
  const attachment = { op: "add", owner, id: `core/selected-skills:${input.seq}`, lifetime: "persistent", turnId: "turn", afterEventSeq: input.seq } as const;
  expect(store.pendingUserMessage("turn")).toBe(input.seq);
  await store.put({ ...attachment, text: "first" });
  await store.put({ ...attachment, text: "file changed" });
  const steer = await user(session, "steer");
  const recovered = fixture(session.journal.events);
  const restored = new ContextSupplements(recovered);
  expect(restored.pendingUserMessage("turn")).toBe(steer.seq);
  expect(restored.get(request, owners).map(value => value.text)).toEqual(["first"]);
  await recovered.append({ type: "turn/end", eventVersion: 1, source, data: { turnId: "turn", reason: "completed" }, surface: null });
  (recovered.journal as SessionJournal).appendMany(createCompactionTransaction({
    surface: recovered.journal.surface, start: 0, end: 1, summary: { kind: "user", messageId: "summary", content: "summary" },
    compactionId: "c", contributorIds: [], summaryDigest: "digest", replacedTokens: { conversation: 0, summarizedConversation: 0 }, estimatorVersion: "test",
  }));
  for (const next of [recovered, fixture(recovered.journal.events)]) {
    const replay = new ContextSupplements(next);
    await replay.refresh(owners);
    expect(replay.get(request, owners)).toEqual([]);
    expect(next.journal.events.filter(event => event.type === SUPPLEMENT_EVENT)).toHaveLength(1);
  }
});

it("keeps the original user input and Skill at the compacted tail through retries, replay and a second compaction in the open Turn", async () => {
  const session = fixture();
  const source = { ownerPluginId: "@actspace/core" };
  const owner = "actspace.context-skills";
  await session.append({ type: "turn/start", eventVersion: 1, source, data: { turnId: "turn" }, surface: null });
  const input = await user(session, "original question");
  await new ContextSupplements(session).put({ op: "add", owner, id: `core/selected-skills:${input.seq}`, lifetime: "persistent",
    turnId: "turn", afterEventSeq: input.seq, text: "original skill" });
  const read = async (session: ContextSession, stepId: string) => {
    const sources = new ContextSourceRegistry();
    sources.register({ id: "skills", owner, fields: ["supplements"], order: 30, criticality: "required",
      get: context => { expect(context.status.plugins["actspace.context.userMessageSeq"]).toBeNull(); } });
    const engine = new ContextEngine({ session, sources, resolve: request => ({
      request, content: { system: { sections: [], modelFacts: [] }, tools: [], supplements: [], conversation: session.journal.surface },
      status: { throughJournalSeq: session.lastSeq, cycle: 0, paths: [], facts: [], plugins: { "actspace.loop": { selectedSkillIds: ["review"] } } },
    }) });
    const context = await engine.getContext({ ...request, stepId, requestId: stepId });
    return (await engine.toLlmInput(context)).messages.map(message => message.content);
  };
  for (const step of ["one", "two"]) {
    await session.append({ type: "assistant/message", eventVersion: 1, source, data: { messageId: step, content: step }, surface: { kind: "append" } });
    const end = session.journal.surface.entries.length - 1;
    (session.journal as SessionJournal).appendMany(createCompactionTransaction({
      surface: session.journal.surface, start: 0, end, summary: { kind: "user", messageId: "summary-" + step, content: "summary" },
      compactionId: step, contributorIds: [], summaryDigest: "digest", replacedTokens: { conversation: 0, summarizedConversation: 0 }, estimatorVersion: "test",
    }));
    const expected = ["summary", step, "original question", expect.stringContaining("original skill")];
    expect(await read(session, step)).toEqual(expected);
    expect(await read(fixture(session.journal.events), step + "-retry")).toEqual(expected);
  }
  expect(session.journal.events.filter(event => event.type === SUPPLEMENT_EVENT)).toHaveLength(1);
  await session.append({ type: "turn/end", eventVersion: 1, source, data: { turnId: "turn", reason: "completed" }, surface: null });
  expect(new ContextSupplements(fixture(session.journal.events)).get(request, new Set([owner]))).toEqual([]);
});

it("isolates Chat from earlier workspace facts and ignores previous user input on a notification wake", async () => {
  const session = fixture();
  const source = { ownerPluginId: "@actspace/core" };
  await session.append({ type: "user/message", eventVersion: 1, source, data: { messageId: "u", agentRunId: "run", content: "question" }, surface: { kind: "append" } });
  await session.append({ type: "turn/start", eventVersion: 1, source, data: { turnId: "turn", agentRunId: "run" }, surface: null });
  const store = new ContextSupplements(session);
  expect(store.pendingUserMessage("turn")).toBe(0);
  const sources = new ContextSourceRegistry();
  const owner = "actspace.context-runtime";
  sources.register({ id: "runtime", owner, order: 0, criticality: "required", fields: ["supplements"],
    get: (context, write) => write({ supplements: [{ owner, id: "runtime-state", text: context.request.turnId === "turn" ? "workspaceRoot=/work" : "mode=chat", sourceEventSeq: -1, afterEventSeq: -1 }] }) });
  const engine = new ContextEngine({ session, sources, resolve: input => ({
    request: input, content: { system: { sections: [], modelFacts: [] }, tools: [], supplements: [], conversation: session.journal.surface },
    status: { throughJournalSeq: session.lastSeq, cycle: 0, paths: [], facts: [], plugins: { "actspace.loop": { mode: input.turnId === "turn" ? "agent" : "chat" } } },
  }) });
  expect((await engine.getContext(request)).content.supplements[0]?.text).toContain("/work");
  await session.append({ type: "turn/end", eventVersion: 1, source, data: { turnId: "turn", reason: "completed" }, surface: null });
  await session.append({ type: "turn/start", eventVersion: 1, source, data: { turnId: "wake", agentRunId: "other" }, surface: null });
  expect(store.pendingUserMessage("wake")).toBeNull();
  const chat = await engine.getContext({ ...request, turnId: "wake" });
  expect(chat.content.supplements.map(item => item.text)).toEqual(["mode=chat"]);
  expect(JSON.stringify(await engine.toLlmInput(chat))).not.toContain("/work");
});

it("keeps distinct steered Skill pairs through compaction and the first fork Turn only", async () => {
  const session = fixture();
  const source = { ownerPluginId: "@actspace/core" };
  const owner = "actspace.context-skills";
  const store = new ContextSupplements(session);
  await session.append({ type: "turn/start", eventVersion: 1, source, data: { turnId: "turn" }, surface: null });
  for (const id of ["A", "B"]) {
    const input = await user(session, id);
    await store.put({ op: "add", owner, id: "core/selected-skills:" + input.seq, text: "skill-" + id,
      lifetime: "persistent", turnId: "turn", afterEventSeq: input.seq });
    expect(store.pendingUserMessage("turn")).toBeNull();
  }
  (session.journal as SessionJournal).appendMany(createCompactionTransaction({
    surface: session.journal.surface, start: 0, end: 2, summary: { kind: "user", messageId: "summary", content: "summary" },
    compactionId: "c", contributorIds: [], summaryDigest: "digest", replacedTokens: { conversation: 0, summarizedConversation: 0 }, estimatorVersion: "test",
  }));
  await session.append({ type: "turn/end", eventVersion: 1, source, data: { turnId: "turn", reason: "forked" }, surface: null });
  await session.append({ type: "turn/start", eventVersion: 1, source, data: { turnId: "fork" }, surface: null });
  const pairs = new ContextSupplements(fixture(session.journal.events)).get({ ...request, turnId: "fork" }, new Set([owner]));
  expect(pairs.map(pair => [pair.replayUser?.messageId, pair.text])).toEqual([["A", "skill-A"], ["B", "skill-B"]]);
  await session.append({ type: "turn/end", eventVersion: 1, source, data: { turnId: "fork", reason: "completed" }, surface: null });
  expect(store.get(request, new Set([owner]))).toEqual([]);
});
