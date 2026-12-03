import { describe, expect, it } from "vitest";
import { MainAgentInbox } from "@actspace/agent";
import { syntheticJournal } from "@actspace/session-journal/testing";
import { fixture } from "./helpers.js";

async function deliveryReads(eventCount: number) {
  const f = await fixture(),
    s = f.detail.space,
    id = s.members[0].sessionId,
    handle = f.handles.get(id)!;
  const { journal, history } = syntheticJournal(eventCount, { textLength: 1 });
  // Use the production Journal with archived history; the fixture still owns the Session runtime port.
  Object.assign(handle.raw, {
    journal,
    append: async (candidate: Parameters<typeof journal.append>[0]) => journal.append(candidate),
    flush: async () => {
      journal.releaseDurable(journal.lastSeq);
    },
  });
  const request = {
    kind: "agent" as const,
    spaceId: s.id,
    from: { kind: "coordinator" as const },
    to: [{ kind: "agent" as const, agentId: f.agent.id }],
    text: "hello",
  };
  // Initial open/replay is cold; measure only delivery on an already-open Session.
  await f.service.deliver(request);
  await f.service.sessionChanged(id);
  new MainAgentInbox(handle.session).pending();
  history.reset();
  await f.service.deliver(request);
  await f.service.sessionChanged(id);
  new MainAgentInbox(handle.session).pending();
  return { eventsRead: history.eventsRead, calls: history.calls };
}
describe("Space delivery hot path", () => {
  it("reads the same archived events with 1k and 10k historical events", async () => {
    const small = await deliveryReads(1_000),
      large = await deliveryReads(10_000);
    expect(large).toEqual(small);
    expect(large.eventsRead).toBe(0);
    expect(large.calls).toBe(0);
  });
});
