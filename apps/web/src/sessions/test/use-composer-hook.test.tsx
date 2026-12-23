import { act, renderHook } from "@testing-library/react";
import { hostsWrapper, FakeHostsStore, fakeClient, fakeConnection, taskSnapshot } from "../../test/helpers/fake-session";
import { EMPTY_OBSERVATION } from "../session-observer";
import { useComposer } from "../use-composer";
import type { SessionObservation } from "../use-session-observation";

const observation = (): SessionObservation => ({ ...EMPTY_OBSERVATION, disconnected: false, loadOlder: async () => {}, applyTasks: vi.fn(), refresh: vi.fn(async () => {}) });

it("refreshes permissions after the Host accepts the change, and keeps the old value when rejected", async () => {
  const client = fakeClient(vi.fn().mockRejectedValueOnce(new Error("无权修改")).mockResolvedValue({}));
  const store = new FakeHostsStore(fakeConnection(client));
  const observed = { ...observation(), permissionMode: "default" as const };
  const { result } = renderHook(() => useComposer("h1", "s1", observed), { wrapper: hostsWrapper(store) });
  await act(async () => { expect(await result.current.setPermissionMode("full-access")).toBe(false); });
  expect(result.current.error).toBe("无权修改");
  expect(result.current.permissionMode).toBe("default");
  expect(observed.refresh).not.toHaveBeenCalled();
  await act(async () => { expect(await result.current.setPermissionMode("auto-review")).toBe(true); });
  expect(observed.refresh).toHaveBeenCalledOnce();
  expect(result.current.error).toBeNull();
});

it("isolates drafts and model overrides between identical session IDs", async () => {
  const a = fakeClient(() => ({})), b = fakeClient(() => ({}));
  const store = new FakeHostsStore([fakeConnection(a, { hostId: "a" }), fakeConnection(b, { hostId: "b" })]);
  const observed = observation();
  const { result, rerender } = renderHook(({ hostId }) => useComposer(hostId, "same", observed), { initialProps: { hostId: "a" }, wrapper: hostsWrapper(store) });
  act(() => result.current.setDraft("A"));
  await act(async () => { await result.current.setModel("p/a"); });
  rerender({ hostId: "b" }); expect(result.current.draft).toBe(""); expect(result.current.model).toBeNull();
  act(() => result.current.setDraft("B")); await act(async () => { await result.current.send(); });
  expect(b.calls).toHaveLength(1); expect(b.calls[0].params.content).toBe("B");
  rerender({ hostId: "a" }); expect(result.current.draft).toBe("A"); expect(result.current.model).toBe("p/a");
  expect(a.calls).toHaveLength(1);
});
it.each([false, true])("keeps edits made before the previous message is acknowledged (switch=%s)", async switched => {
  let release!: () => void;
  const client = fakeClient(() => new Promise<void>(resolve => { release = resolve; }));
  const store = new FakeHostsStore(fakeConnection(client));
  const observed = observation();
  const { result, rerender } = renderHook(({ id }) => useComposer("h1", id, observed), { initialProps: { id: "s1" }, wrapper: hostsWrapper(store) });
  act(() => result.current.setDraft("第一条"));
  let pending!: Promise<boolean>;
  act(() => { pending = result.current.send(); });
  act(() => result.current.setDraft("第二条"));
  if (switched) {
    rerender({ id: "s2" });
    act(() => result.current.setDraft("别的会话"));
  }
  await act(async () => { release(); expect(await pending).toBe(true); });
  expect(result.current.draft).toBe(switched ? "别的会话" : "第二条");
  const restored = renderHook(() => useComposer("h1", "s1", observed), { wrapper: hostsWrapper(store) });
  expect(restored.result.current.draft).toBe("第二条");
  expect(client.calls.map(call => call.params.content)).toEqual(["第一条"]);
});

it("preserves a pending submission ID when its server reconnects", async () => {
  const a = fakeClient(() => { throw new Error("network"); }), b = fakeClient(() => ({}));
  const store = new FakeHostsStore(fakeConnection(a));
  const observed = observation();
  const { result } = renderHook(() => useComposer("h1", "same", observed), { wrapper: hostsWrapper(store) });
  act(() => result.current.setDraft("retry")); await act(async () => { expect(await result.current.send()).toBe(false); });
  expect(result.current.draft).toBe("retry");
  act(() => store.set(fakeConnection(b)));
  await act(async () => { expect(await result.current.send()).toBe(true); });
  expect(b.calls[0].params.submissionId).toBe(a.calls[0].params.submissionId);
});
it("does not apply a late task snapshot to a different server's observation", async () => {
  let release!: (value: unknown) => void;
  const a = fakeClient(() => new Promise(resolve => { release = resolve; })), b = fakeClient(() => ({}));
  const store = new FakeHostsStore([fakeConnection(a, { hostId: "a" }), fakeConnection(b, { hostId: "b" })]);
  const first = { ...observation(), tasks: taskSnapshot() }, second = observation();
  const { result, rerender } = renderHook(({ hostId }) => useComposer(hostId, "same", hostId === "a" ? first : second), { initialProps: { hostId: "a" }, wrapper: hostsWrapper(store) });
  let pending!: Promise<boolean>; act(() => { pending = result.current.cancel("t1"); });
  rerender({ hostId: "b" });
  await act(async () => { release({ snapshot: { sessionId: "same", revision: 1 } }); await pending; });
  expect(first.applyTasks).toHaveBeenCalledOnce(); expect(second.applyTasks).not.toHaveBeenCalled();
});

it("writes no configuration when a session is opened, refreshed or switched, only when the user picks a model", async () => {
  const client = fakeClient(() => ({ snapshot: taskSnapshot() }));
  const store = new FakeHostsStore(fakeConnection(client));
  const observed = observation();
  const { result, rerender } = renderHook(({ sessionId }) => useComposer("h1", sessionId, observed), { initialProps: { sessionId: "s1" }, wrapper: hostsWrapper(store) });
  rerender({ sessionId: "s1" }); rerender({ sessionId: "s2" });
  expect(client.calls).toHaveLength(0);
  await act(async () => { await result.current.setModel(null); });
  expect(client.calls.map(call => call.params.configuration)).toEqual([{ model: null }]);
});
