import { describe, expect, it } from "vitest";
import { AgentRegistry } from "../registry.js";

describe("AgentRegistry", () => {
  it("publishes and unpublishes handles with conflict protection", async () => {
    const registry = new AgentRegistry();
    const agent = { agentId: "a", descriptor: {} as never, scope: {} as never, session: {} as never, subject: { agentId: "a", scopeId: "scope-a" }, dispose: async () => undefined };
    const remove = registry.publish(agent);
    expect(registry.get("a")).toBe(agent);
    expect(() => registry.publish(agent)).toThrow("already exists");
    remove();
    expect(registry.list()).toEqual([]);
  });

  it("records which Harness published each Agent without splitting the table", () => {
    const registry = new AgentRegistry();
    const make = (agentId: string) => ({ agentId, descriptor: {} as never, scope: {} as never, session: {} as never, subject: { agentId, scopeId: `scope-${agentId}` }, dispose: async () => undefined });
    const removeA = registry.publish(make("main:a"), { harnessId: "main" });
    registry.publish(make("main:b"), { harnessId: "agt_1" });
    registry.publish(make("main:c"));
    expect(registry.list().map(agent => agent.agentId)).toEqual(["main:a", "main:b", "main:c"]);
    expect(registry.harnessOf("main:a")).toBe("main");
    expect(registry.harnessOf("main:b")).toBe("agt_1");
    expect(registry.harnessOf("main:c")).toBeUndefined();
    removeA();
    expect(registry.harnessOf("main:a")).toBeUndefined();
  });
});
