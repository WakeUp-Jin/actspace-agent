import { afterEach, expect, it, vi } from "vitest";
import { HostDesk, DeskCallError } from "../desk.js";
import { HostObservations } from "../observation.js";

afterEach(() => { vi.useRealTimers(); });
const make = (online = true) => {
  const published: unknown[][] = [];
  const desk = new HostDesk({ online: () => online, publish: calls => { published.push([...calls]); } });
  return { desk, published };
};
const call = { sessionId: "s", method: "space.message" as const, params: { to: ["a"], text: "hi" } };

it("fails at once when no computer is subscribed, without queueing or publishing", async () => {
  const { desk, published } = make(false);
  await expect(desk.call(call)).rejects.toMatchObject({ code: "OFFLINE", message: "电脑不在线，没有执行。" });
  expect(published).toEqual([]); expect(desk.pending().calls).toEqual([]);
});
it("publishes the call, lists it as pending, and hands the computer's result back", async () => {
  const { desk, published } = make();
  const result = desk.call(call);
  const [{ callId }] = published[0] as [{ callId: string }];
  expect(desk.pending().calls).toMatchObject([{ callId, sessionId: "s", method: "space.message" }]);
  desk.reply({ callId, result: { delivered: true } });
  await expect(result).resolves.toEqual({ delivered: true });
  expect(desk.pending().calls).toEqual([]);
});
it("turns an error reply into a DeskCallError that keeps the computer's code", async () => {
  const { desk, published } = make();
  const result = desk.call(call);
  desk.reply({ callId: (published[0]![0] as { callId: string }).callId, error: { code: "NOT_MEMBER", message: "不在这个 Space 里" } });
  await expect(result).rejects.toBeInstanceOf(DeskCallError);
  await expect(result).rejects.toMatchObject({ code: "NOT_MEMBER", message: "不在这个 Space 里" });
});
it("gives up after 60 seconds and then rejects a late reply as CONFLICT", async () => {
  vi.useFakeTimers();
  const { desk, published } = make();
  const result = desk.call(call); const settled = expect(result).rejects.toMatchObject({ code: "TIMEOUT", message: "电脑没有回应，没有执行。" });
  await vi.advanceTimersByTimeAsync(59_999);
  expect(desk.pending().calls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(2); await settled;
  expect(() => desk.reply({ callId: (published[0]![0] as { callId: string }).callId, result: null })).toThrow(expect.objectContaining({ kind: "CONFLICT" }));
});
it("lets a call ask for a longer wait (send_file) but never past the cap", async () => {
  vi.useFakeTimers();
  const { desk, published } = make();
  const result = desk.call({ ...call, timeoutMs: 120_000 }); const settled = expect(result).rejects.toMatchObject({ code: "TIMEOUT" });
  await vi.advanceTimersByTimeAsync(100_000);
  expect(desk.pending().calls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(21_000); await settled;
  const capped = desk.call({ ...call, timeoutMs: 99 * 60_000 });
  expect(Date.parse((published[1]![0] as { expiresAt: string }).expiresAt) - Date.now()).toBeLessThanOrEqual(10 * 60_000);
  desk.dispose(); await expect(capped).rejects.toMatchObject({ code: "ABORTED" });
});
it("answering an unknown callId is a CONFLICT", () => {
  const { desk } = make();
  expect(() => desk.reply({ callId: "nope", result: 1 })).toThrow(expect.objectContaining({ kind: "CONFLICT" }));
});
it("an aborted caller settles at once and leaves nothing pending", async () => {
  const { desk } = make(); const controller = new AbortController();
  const result = desk.call({ ...call, signal: controller.signal }); controller.abort();
  await expect(result).rejects.toMatchObject({ code: "ABORTED" }); expect(desk.pending().calls).toEqual([]);
  await expect(desk.call({ ...call, signal: controller.signal })).rejects.toMatchObject({ code: "ABORTED" });
});
it("keeps the latest Space context per session and carries notices forward until new ones arrive", () => {
  const { desk } = make();
  desk.setTurnContext("s", { system: "one", notices: "n1" });
  desk.setTurnContext("s", { system: "two" });
  expect(desk.turnContext("s")).toEqual({ system: "two", notices: "n1" });
  desk.setTurnContext("s", { system: "three", notices: "n2" });
  expect(desk.turnContext("s")).toEqual({ system: "three", notices: "n2" });
  expect(desk.turnContext("other")).toBeUndefined();
});
it("online follows whether anything observes the host topic", async () => {
  const observations = new HostObservations("epoch");
  expect(observations.hasSubscribers("host")).toBe(false);
  const closers: (() => void)[] = [];
  await observations.observe("host", async () => ({}), { deviceId: "d", connectionId: "c", notify() {}, onClose: cleanup => { closers.push(cleanup); }, afterReply() {} });
  expect(observations.hasSubscribers("host")).toBe(true); expect(observations.hasSubscribers("s")).toBe(false);
  for (const close of closers) close();
  expect(observations.hasSubscribers("host")).toBe(false);
});
