import { act, renderHook } from "@testing-library/react";
import { hostsWrapper, FakeHostsStore, fakeClient, fakeConnection } from "../../test/helpers/fake-session";
import { useApprovalDecision } from "../use-approval-decision";

it("sends an approval only to its owning server and removes its pending entry", async () => {
  const a = fakeClient(() => null), b = fakeClient(() => null);
  const store = new FakeHostsStore([fakeConnection(a, { hostId: "a" }), fakeConnection(b, { hostId: "b" })]);
  const decided = vi.spyOn(store, "approvalDecided");
  const { result } = renderHook(() => useApprovalDecision("b", "same", "request"), { wrapper: hostsWrapper(store) });
  await act(async () => result.current.decide("once"));
  expect(a.calls).toEqual([]); expect(b.calls[0]).toEqual({ method: "approvals.decide", params: { sessionId: "same", requestId: "request", kind: "once" } });
  expect(decided).toHaveBeenCalledWith("b", "same", "request"); expect(result.current.state.status).toBe("done");
});
it("ignores the previous server's late decision state after switching", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const a = fakeClient(() => gate), b = fakeClient(() => null);
  const store = new FakeHostsStore([fakeConnection(a, { hostId: "a" }), fakeConnection(b, { hostId: "b" })]);
  const { result, rerender } = renderHook(({ hostId }) => useApprovalDecision(hostId, "same", "request"), { initialProps: { hostId: "a" }, wrapper: hostsWrapper(store) });
  let pending!: Promise<void>; act(() => { pending = result.current.decide("deny"); });
  rerender({ hostId: "b" });
  await act(async () => { release(); await pending; });
  expect(result.current.state.status).toBe("idle");
  await act(async () => result.current.decide("once")); expect(b.calls).toHaveLength(1);
});
