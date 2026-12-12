import { afterEach, expect, it, vi } from "vitest";
import { HostDesk, DeskCallError } from "../desk.js";
import { HostObservations } from "../observation.js";

afterEach(() => { vi.useRealTimers(); });
const make = (online = true) => {
  const published: unknown[][] = [];
  const desk = new HostDesk({ online: () => online, publish: calls => { published.push([...calls]); } });
  track(desk);
  return { desk, published };
};
function track(desk: HostDesk, active = "t") {
  const tasks = ["t", "next"].map(taskId => ({taskId, content: {spaceReturn: {spaceId: "space", deviceId: taskId === "t" ? "d" : "other", context: {system: taskId}}}}));
  desk.track({sessionId:"s", tasks:[...tasks, {taskId:"continue", continuationOf:"t"}], runs:[{taskId:active, state:"running"}]} as import("@actspace/shared/runtime-v2").TaskSnapshot);
}
const call = { taskId: "t", sessionId: "s", method: "space.message" as const, params: { to: ["a"], text: "hi" } };

it("fails at once when no computer is subscribed, without queueing or publishing", async () => {
  const { desk, published } = make(false);
  await expect(desk.call(call)).rejects.toMatchObject({ code: "OFFLINE", message: "电脑不在线，没有执行。" });
  expect(published).toEqual([]); expect(desk.pending("d").calls).toEqual([]);
});
it("publishes the call, lists it as pending, and hands the computer's result back", async () => {
  const { desk, published } = make();
  const result = desk.call(call);
  const [{ callId }] = published[0] as [{ callId: string }];
  expect(desk.pending("d").calls).toMatchObject([{ callId, sessionId: "s", method: "space.message" }]);
  desk.reply({ callId, result: {messageId:"m", delivered: [], at:"now"} }, "d");
  await expect(result).resolves.toEqual({messageId:"m", delivered: [], at:"now"});
  expect(desk.pending("d").calls).toEqual([]);
});
it("turns an error reply into a DeskCallError that keeps the computer's code", async () => {
  const { desk, published } = make();
  const result = desk.call(call);
  desk.reply({ callId: (published[0]![0] as { callId: string }).callId, error: { code: "NOT_MEMBER", message: "不在这个 Space 里" } }, "d");
  await expect(result).rejects.toBeInstanceOf(DeskCallError);
  await expect(result).rejects.toMatchObject({ code: "NOT_MEMBER", message: "不在这个 Space 里" });
});
it("gives up after 60 seconds and then rejects a late reply as CONFLICT", async () => {
  vi.useFakeTimers();
  const { desk, published } = make();
  const result = desk.call(call); const settled = expect(result).rejects.toMatchObject({ code: "TIMEOUT", message: "电脑没有回应，没有执行。" });
  await vi.advanceTimersByTimeAsync(59_999);
  expect(desk.pending("d").calls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(2); await settled;
  expect(() => desk.reply({ callId: (published[0]![0] as { callId: string }).callId, result: {path:"x"} }, "d")).toThrow(expect.objectContaining({ kind: "CONFLICT" }));
});
it("lets a call ask for a longer wait (send_file) but never past the cap", async () => {
  vi.useFakeTimers();
  const { desk, published } = make();
  const result = desk.call({ ...call, timeoutMs: 120_000 }); const settled = expect(result).rejects.toMatchObject({ code: "TIMEOUT" });
  await vi.advanceTimersByTimeAsync(100_000);
  expect(desk.pending("d").calls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(21_000); await settled;
  const capped = desk.call({ ...call, timeoutMs: 99 * 60_000 });
  expect(Date.parse((published[1]![0] as { expiresAt: string }).expiresAt) - Date.now()).toBeLessThanOrEqual(10 * 60_000);
  desk.dispose(); await expect(capped).rejects.toMatchObject({ code: "ABORTED" });
});
it("answering an unknown callId is a CONFLICT", () => {
  const { desk } = make();
  expect(() => desk.reply({ callId: "nope", result: {path:"x"} }, "d")).toThrow(expect.objectContaining({ kind: "CONFLICT" }));
});
it("an aborted caller settles at once and leaves nothing pending", async () => {
  const { desk } = make(); const controller = new AbortController();
  const result = desk.call({ ...call, signal: controller.signal }); controller.abort();
  await expect(result).rejects.toMatchObject({ code: "ABORTED" }); expect(desk.pending("d").calls).toEqual([]);
  await expect(desk.call({ ...call, signal: controller.signal })).rejects.toMatchObject({ code: "ABORTED" });
});
it("isolates a queued submission and resolves a continuation to its source task and device", async () => {
  const { desk } = make();
  expect(desk.route("s")).toEqual({taskId:"t",spaceId:"space"});
  expect(desk.turnContext("s")).toEqual({system:"t"});
  const result = desk.call(call);
  const [{callId}] = desk.pending("d").calls;
  expect(desk.pending("other").calls).toEqual([]);
  expect(() => desk.reply({callId, result:{path:"x"}}, "other")).toThrow(/another device/);
  track(desk, "continue");
  expect(desk.route("s")?.taskId).toBe("t");
  track(desk, "next");
  await expect(result).rejects.toMatchObject({code:"ABORTED"});
  await expect(desk.call(call)).rejects.toMatchObject({code:"NOT_MEMBER"});
  expect(desk.turnContext("s")).toEqual({system:"next"});
  expect(desk.turnContext("other")).toBeUndefined();
});
it("online follows whether anything observes the host topic", async () => {
  const observations = new HostObservations("epoch", "h");
  expect(observations.hasSubscribers("host")).toBe(false);
  const closers: (() => void)[] = [];
  await observations.observe("host", async () => ({}), { deviceId: "d", connectionId: "c", notify() {}, onClose: cleanup => { closers.push(cleanup); }, afterReply() {} });
  expect(observations.hasSubscribers("host")).toBe(true); expect(observations.hasSubscribers("s")).toBe(false);
  for (const close of closers) close();
  expect(observations.hasSubscribers("host")).toBe(false);
});
