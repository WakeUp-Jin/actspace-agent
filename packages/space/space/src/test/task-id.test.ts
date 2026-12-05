import { describe, expect, it } from "vitest";
import { fixture } from "./helpers.js";

describe("agent message task id", () => {
  it("stores taskId on an assignment message and keeps it after reload; messages without it have no such key", async () => {
    const f = await fixture();
    const spaceId = f.detail.space.id;
    const to = [{ kind: "agent" as const, agentId: f.agent.id }];
    const base = { kind: "agent" as const, spaceId, from: { kind: "coordinator" as const }, to };
    await f.service.deliver({ ...base, text: "do T1", taskId: "T1" });
    await f.service.deliver({ ...base, text: "just a nudge" });
    const check = async (service: typeof f.service) => {
      const entries = (await service.messages(spaceId)).entries;
      expect(entries).toHaveLength(2);
      expect(entries[0]).toMatchObject({ kind: "agent", taskId: "T1" });
      expect("taskId" in entries[1]!).toBe(false);
    };
    await check(f.service);
    await check(await f.reopen());
  });
});
