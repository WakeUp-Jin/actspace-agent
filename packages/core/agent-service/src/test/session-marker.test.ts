import { expect, it, vi } from "vitest";
import { AgentApplication } from "../application.js";

it("创建主会话时把工程师标记交给会话服务，并照常初始化运行服务", async () => {
  const marker = { runId: "run-1" };
  const session = { header: { sessionId: "engineer", harnessEngineer: marker } };
  const snapshot = { sessionId: "engineer", harnessEngineer: marker };
  const create = vi.fn(async () => session);
  const initialize = vi.fn(async () => {});
  const services: Record<string, unknown> = {
    "session.runtime": { create, snapshot: () => snapshot },
    "agent.runtime": { runs: { initialize } },
  };
  const app = new AgentApplication({ get: (key: string) => services[key] } as never);
  expect(await app.createMainSession("engineer", "/workspace", "agent", undefined, marker)).toBe(snapshot);
  expect(create).toHaveBeenCalledWith("engineer", "/workspace", "agent", undefined, marker, undefined);
  expect(initialize).toHaveBeenCalledWith("engineer");
  await app.createMainSession("normal");
  expect(create).toHaveBeenLastCalledWith("normal", undefined, "agent", undefined, undefined, undefined);
  const ownership = { agentId: "agt_test", space: { spaceId: "spc_test", role: "worker" as const } };
  await app.createMainSession("worker", "/workspace", "agent", undefined, undefined, ownership);
  expect(create).toHaveBeenLastCalledWith("worker", "/workspace", "agent", undefined, undefined, ownership);
});

it("persists owner changes under the Session operation lock, including return to base", async () => {
  const append = vi.fn(async () => {});
  const flush = vi.fn(async () => {});
  const session = { append, flush };
  const exclusive = vi.fn(async (_id: string, operation: () => Promise<unknown>) => operation());
  const services: Record<string, unknown> = {
    "session.runtime": { resume: async () => session, snapshot: () => ({ sessionId: "owned" }) },
    "agent.runtime": { runs: { service: { exclusive } } },
  };
  const app = new AgentApplication({ get: (key: string) => services[key] } as never);
  for (const ownerAgentId of ["agt_one", "agt_two", null]) {
    expect(await app.updateSessionOwner("owned", ownerAgentId)).toEqual({ sessionId: "owned" });
    expect(append).toHaveBeenLastCalledWith(expect.objectContaining({ type: "session/agent-set", data: { ownerAgentId } }));
  }
  expect(exclusive).toHaveBeenCalledTimes(3);
  expect(exclusive).toHaveBeenCalledWith("owned", expect.any(Function));
  expect(flush).toHaveBeenCalledTimes(3);
});
