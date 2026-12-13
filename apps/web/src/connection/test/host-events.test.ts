import { HostEventRouter } from "../host-events";

const event = (subscriptionId: string, value: number, cursor = 1) => ({ subscriptionId, epoch: "e1", generation: 1, sourceHostId: "h1", sourceEpoch: "e1", cursor, value: { kind: "activity" as const, sessionId: String(value), running: true } });

it("delivers events to their subscription and replays ones that arrived before the listener", () => {
  const router = new HostEventRouter();
  router.accept(event("a", 1));
  router.accept(event("b", 2));
  const seen: unknown[] = [];
  router.on("a", value => seen.push(value));
  router.accept(event("a", 3, 2));
  expect(seen).toEqual([event("a", 1).value, event("a", 3).value]);
  router.forget("b");
  const other: unknown[] = [];
  router.on("b", value => other.push(value));
  expect(other).toEqual([]);
});
