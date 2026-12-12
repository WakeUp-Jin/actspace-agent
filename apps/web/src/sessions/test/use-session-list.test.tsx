import { act, renderHook, waitFor } from "@testing-library/react";
import { hostsWrapper, fakeClient, fakeConnection, FakeHostsStore } from "../../test/helpers/fake-session";
import { SESSION_LIST_DEBOUNCE_MS, useSessionList } from "../use-session-list";

afterEach(() => vi.useRealTimers());

it("keeps refreshing while sessions-changed events stream in", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const client = fakeClient(method => method === "sessions.list" ? [] : null);
  const connection = fakeConnection(client);
  const wrapper = hostsWrapper(new FakeHostsStore(connection));
  const { result } = renderHook(() => useSessionList("h1"), { wrapper });
  await waitFor(() => expect(result.current.sessions).toEqual([]));
  const lists = () => client.calls.filter(call => call.method === "sessions.list").length;
  // 流式输出时事件间隔远小于刷新窗口：也要按窗口持续刷新，而不是等事件停下来。
  for (let i = 0; i < 10; i++) {
    act(() => { connection.events.accept({ subscriptionId: "sub-host", epoch: "e1", generation: 1, sourceHostId: "h1", sourceEpoch: "e1", cursor: i + 1, value: { kind: "sessions-changed" } }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(SESSION_LIST_DEBOUNCE_MS / 2); });
  }
  expect(lists()).toBeGreaterThanOrEqual(1 + 4);
});

it("loads only the selected server, ignores a stale response, and filters archived sessions", async () => {
  let release!: (value: unknown) => void;
  const a = fakeClient(() => new Promise(resolve => { release = resolve; }));
  const b = fakeClient(() => [{ sessionId: "b", metadata: { archived: false } }, { sessionId: "archived", metadata: { archived: true } }]);
  const store = new FakeHostsStore([fakeConnection(a, { hostId: "a" }), fakeConnection(b, { hostId: "b" })]);
  const { result, rerender } = renderHook(({ hostId }) => useSessionList(hostId), { initialProps: { hostId: "a" }, wrapper: hostsWrapper(store) });
  expect(a.calls).toHaveLength(1); expect(b.calls).toHaveLength(0);
  rerender({ hostId: "b" });
  await waitFor(() => expect(result.current.sessions?.map(item => item.sessionId)).toEqual(["b"]));
  await act(async () => release([{ sessionId: "a", metadata: { archived: false } }]));
  expect(result.current.sessions?.map(item => item.sessionId)).toEqual(["b"]);
  act(() => store.set(null, false, "b"));
  expect(result.current.sessions?.map(item => item.sessionId)).toEqual(["b"]);
});
