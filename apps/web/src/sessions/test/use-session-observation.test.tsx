import { act, renderHook, waitFor } from "@testing-library/react";
import { hostsWrapper, fakeClient, fakeConnection, FakeHostsStore, observeResult, observationFixture, taskSnapshot } from "../../test/helpers/fake-session";
import { useSessionObservation } from "../use-session-observation";

const run = (state = "running") => ({ runId: "r1", taskId: "t1", harness: {}, configuration: { model: "mock/mock" }, state, result: null });
const liveDelta = (message: string) => ({ kind: "live", event: { kind: "assistant-delta", sessionId: "s1", agentRunId: "r1", turnId: "t", requestId: "q", messageId: "m1", message } } as const);

it("observes on mount, shows live deltas and unobserves on unmount", async () => {
  const client = fakeClient(method => method === "sessions.observe" ? observeResult("s1", { tasks: taskSnapshot({ runs: [run()] }) }) : null);
  const connection = fakeConnection(client);
  const store = new FakeHostsStore(connection);
  const { result, unmount } = renderHook(() => useSessionObservation("h1", "s1"), { wrapper: hostsWrapper(store) });
  await waitFor(() => expect(result.current.status).toBe("ready"));
  expect(result.current).toMatchObject({ title: "测试会话", running: true, runId: "r1", agentMode: "agent", agentModeRevision: 3 });
  act(() => { connection.events.accept({ subscriptionId: "sub-1", epoch: "e1", generation: 1, sourceHostId: "h1", sourceEpoch: "e1", cursor: 2, value: liveDelta("你好") }); });
  await waitFor(() => expect(result.current.items.some(item => item.type === "block" && item.block.kind === "assistant" && item.block.content === "你好")).toBe(true));
  unmount();
  expect(client.calls.map(call => call.method)).toEqual(["sessions.observe", "sessions.unobserve"]);
  expect(client.calls[1].params).toEqual({ subscriptionId: "sub-1" });
});

it("buffers events that arrive before the snapshot is applied", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const client = fakeClient(async method => { if (method === "sessions.observe") { await gate; return observeResult("s1", { tasks: taskSnapshot({ runs: [run()] }) }); } return null; });
  const connection = fakeConnection(client);
  const store = new FakeHostsStore(connection);
  const { result } = renderHook(() => useSessionObservation("h1", "s1"), { wrapper: hostsWrapper(store) });
  release();
  await waitFor(() => expect(client.calls.length).toBe(1));
  connection.events.accept({ subscriptionId: "sub-1", epoch: "e1", generation: 1, sourceHostId: "h1", sourceEpoch: "e1", cursor: 2, value: liveDelta("早到") });
  await waitFor(() => expect(result.current.status).toBe("ready"));
  await waitFor(() => expect(result.current.items.length).toBe(1));
});

it("replaces the snapshot on a new epoch and re-observes after reconnect, keeping old content meanwhile", async () => {
  const first = fakeClient(method => method === "sessions.observe" ? observeResult("s1", { title: "旧标题" }) : null);
  const connection1 = fakeConnection(first, { epoch: "e1" });
  const store = new FakeHostsStore(connection1);
  const { result } = renderHook(() => useSessionObservation("h1", "s1"), { wrapper: hostsWrapper(store) });
  await waitFor(() => expect(result.current.title).toBe("旧标题"));

  act(() => store.set(null));
  expect(result.current.disconnected).toBe(true);
  expect(result.current.title).toBe("旧标题");

  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const second = fakeClient(async method => { if (method === "sessions.observe") { await gate; return { ...observeResult("s1", { title: "新标题", subscriptionId: "sub-2" }), epoch: "e2" }; } return null; });
  const connection2 = fakeConnection(second, { epoch: "e2" });
  act(() => store.set(connection2));
  expect(result.current).toMatchObject({ disconnected: false, status: "loading", title: "旧标题" });
  release();
  await waitFor(() => expect(result.current).toMatchObject({ status: "ready", title: "新标题", epoch: "e2" }));
  expect(second.calls.filter(call => call.method === "sessions.observe")).toHaveLength(1);
});

it("pages older history through sessions.page with beforeSeq", async () => {
  const observed = observeResult("s1");
  (observed.snapshot.observation.window as { beforeSeq: number | null }).beforeSeq = 4;
  const client = fakeClient(method => method === "sessions.observe" ? observed : method === "sessions.page" ? observationFixture("s1") : null);
  const store = new FakeHostsStore(fakeConnection(client));
  const { result } = renderHook(() => useSessionObservation("h1", "s1"), { wrapper: hostsWrapper(store) });
  await waitFor(() => expect(result.current.hasMore).toBe(true));
  await act(async () => { await result.current.loadOlder(); });
  expect(client.calls.find(call => call.method === "sessions.page")?.params).toEqual({ sessionId: "s1", beforeSeq: 4 });
});

it("compares queue revisions only within the same history on reconnect", async () => {
  const client = fakeClient(method => method === "sessions.observe" ? observeResult("s1", { tasks: taskSnapshot({ revision: 70, runs: [run()] }) }) : null);
  const store = new FakeHostsStore(fakeConnection(client));
  const { result } = renderHook(() => useSessionObservation("h1", "s1"), { wrapper: hostsWrapper(store) });
  await waitFor(() => expect(result.current.status).toBe("ready"));
  expect(result.current.running).toBe(true);
  const updated = { ...taskSnapshot({ revision: 28 }), historyGeneration: 1 };
  await act(async () => result.current.applyTasks(updated));
  expect(result.current.running).toBe(false);
  expect(result.current.tasks).toMatchObject({ historyGeneration: 1, revision: 28 });
  await act(async () => result.current.applyTasks(taskSnapshot({ revision: 74 })));
  expect(result.current.tasks).toMatchObject({ historyGeneration: 1, revision: 28 });
});

it("reloads the whole Session and its task snapshot when the Journal was rewound", async () => {
  let rewound = false;
  const client = fakeClient(method => {
    if (method === "sessions.observe") return observeResult("s1", { title: "旧标题", tasks: taskSnapshot({ revision: 9 }) });
    if (method === "sessions.page") return observationFixture("s1", { title: rewound ? "回退后" : "旧标题", seq: 3 });
    if (method === "tasks.command") return { snapshot: taskSnapshot({ revision: 1 }) };
    if (method === "approvals.list") return [];
    return null;
  });
  const connection = fakeConnection(client);
  const store = new FakeHostsStore(connection);
  const { result } = renderHook(() => useSessionObservation("h1", "s1"), { wrapper: hostsWrapper(store) });
  await waitFor(() => expect(result.current.status).toBe("ready"));
  rewound = true;
  // The rewind's own update carries a seq below what the store holds; it must not count as a gap or be merged.
  act(() => { connection.events.accept({ subscriptionId: "sub-1", epoch: "e1", generation: 1, sourceHostId: "h1", sourceEpoch: "e1", cursor: 2, value: { kind: "projection", update: { sessionId: "s1", throughJournalSeq: 3, values: {},
    event: { recordKind: "event", seq: 3, type: "session/rewound", eventVersion: 1, criticality: "required", time: "2026-10-17T00:00:00Z",
      source: { ownerPluginId: "session" }, data: {}, surface: null, provenance: { sourceEventSeqs: [], contributorIds: [], runtimeSelectionSeq: null } } } } }); });
  await waitFor(() => expect(result.current.title).toBe("回退后"));
  // The smaller task revision is accepted after the rewind.
  await waitFor(() => expect(result.current.tasks?.revision).toBe(1));
  expect(client.calls.find(call => call.method === "tasks.command")?.params).toEqual({ sessionId: "s1", op: "snapshot" });
});

it("never carries a same-named session across server boundaries even at the same epoch", async () => {
  const a = fakeClient(method => method === "sessions.observe" ? observeResult("s1", { title: "A" }) : null);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const b = fakeClient(async method => { if (method === "sessions.observe") { await gate; return observeResult("s1", { title: "B" }); } return null; });
  const store = new FakeHostsStore([fakeConnection(a, { hostId: "a" }), fakeConnection(b, { hostId: "b" })]);
  const { result, rerender } = renderHook(({ hostId }) => useSessionObservation(hostId, "s1"), { initialProps: { hostId: "a" }, wrapper: hostsWrapper(store) });
  await waitFor(() => expect(result.current.title).toBe("A"));
  rerender({ hostId: "b" });
  expect(result.current.title).toBeNull();
  release(); await waitFor(() => expect(result.current.title).toBe("B"));
});
