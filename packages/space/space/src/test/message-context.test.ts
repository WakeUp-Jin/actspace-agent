import { expect, it, vi } from "vitest";
import { MainAgentInbox } from "@actspace/agent";
import { SpaceMessages } from "../messages.js";
import { fixture } from "./helpers.js";

it("renders delivery envelopes for each recipient's Harness and keeps the shared event text unchanged", async () => {
  const f = await fixture();
  const space = f.detail.space;
  const textsForSession = vi.fn(async (sessionId: string) => (_id: string, variables?: import("@actspace/shared").ContextTextVariables) => `${sessionId}_PRIVATE: ${variables?.text}`);
  const log = new SpaceMessages(`${f.root}/isolated`, space.id, undefined, textsForSession);
  await log.open();
  try {
    const recipients = [{ kind: "coordinator" as const }, { kind: "agent" as const, agentId: f.agent.id }];
    await log.deliver(space, { kind: "agent", spaceId: space.id, from: { kind: "user" }, to: recipients, text: "shared task" }, f.runtime, () => {});
    for (const sessionId of [space.coordinator.sessionId, space.members[0].sessionId]) {
      const messages = new MainAgentInbox(await f.runtime.open(sessionId)).pending();
      expect(messages.at(-1)?.content).toBe(`${sessionId}_PRIVATE: shared task`);
      expect(textsForSession).toHaveBeenCalledWith(sessionId);
    }
    expect(log.page().entries[0].preview).toBe("shared task");
  } finally { await log.close(); }
});
