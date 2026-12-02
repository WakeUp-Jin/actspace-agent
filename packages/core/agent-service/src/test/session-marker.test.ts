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
  expect(create).toHaveBeenCalledWith("engineer", "/workspace", "agent", undefined, marker);
  expect(initialize).toHaveBeenCalledWith("engineer");
  await app.createMainSession("normal");
  expect(create).toHaveBeenLastCalledWith("normal", undefined, "agent", undefined, undefined);
});
