import { expect, it } from "vitest";
import { createCoreCodecRegistry, createSessionHeader } from "@actspace/session-journal";
import { createSessionProjectionService } from "@actspace/session-projection";
import { codecs } from "../codec.js";
import { TODO_EVENT_TYPE } from "../manifest.js";

it("runs todo_write through Journal and projection, reads it back and removes tools on dispose", async () => {
  const { SessionHandle } = await import("@actspace/session-persistence");
  const { ToolRuntime } = await import("@actspace/tool-runtime");
  const { apply } = await import("../plugin.js");
  const { apply: applyProjection } = await import("../projection-plugin.js");
  const registry = createCoreCodecRegistry(codecs);
  const header = createSessionHeader({ sessionId: "todo-golden", createdAt: "2026-09-28T00:00:00Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });
  const session = SessionHandle.createEphemeral({ header, registry });
  const tools = new ToolRuntime();
  const projectionService = createSessionProjectionService();
  let cleanup: (() => Promise<void>) | undefined;
  const ctx = { get: (id: string) => ({ "tools.runtime": tools, "session.runtime": { getOpen: () => session }, "session.projection": projectionService })[id], provide: () => undefined, effect: (factory: () => () => Promise<void>) => { cleanup = factory(); } };
  applyProjection({ ...ctx, effect: () => {} } as never);
  apply(ctx as never);
  const projection = projectionService.createRegistry();
  projectionService.applyContributors(projection, text => text);
  const env: import("@actspace/tool-runtime").ToolPreparedEnvironment = {
    workspaceRoot: "/workspace", hostCapabilities: new Set(), capabilitySet: { ids: [], has: () => false, get: () => { throw Error("unused"); } },
    journal: { recordDispatch: async () => {}, checkpointBeforeBody: async () => {}, commitResult: async () => {} }, createArtifact: async () => { throw Error("unused"); },
  };
  const run = (name: string, args: unknown) => tools.executeBatch([{ name, callId: name, arguments: args, sessionId: header.sessionId, agentRunId: "run", turnId: "turn", stepId: "step" }], env);
  const write = await run("todo_write", { todos: [{ content: "Complete migration", status: "in_progress" }] });
  expect(write[0]?.status).toBe("completed");
  expect(session.journal.events.map(event => event.type)).toEqual([TODO_EVENT_TYPE]);
  projection.sync(header.sessionId, session.journal.events);
  expect(projection.snapshot(header.sessionId).values.todos).toEqual([expect.objectContaining({ text: "Complete migration", state: "in_progress" })]);
  expect(JSON.stringify(await run("todo_read", {}))).toContain("Complete migration");
  await cleanup!();
  await expect(run("todo_read", {})).rejects.toMatchObject({ failure: { code: "TOOL_NOT_FOUND" } });
  await session.close();
});

it("two Harness copies of the projection hold one contributor id without colliding (V1-02 §5)", async () => {
  const { apply: applyProjection } = await import("../projection-plugin.js");
  const projectionService = createSessionProjectionService();
  const mount = (harnessId: string) => {
    const cleanups: Array<() => void> = [];
    applyProjection({ get: (id: string) => id === "session.projection" ? projectionService : undefined, effect: (factory: () => () => void) => { cleanups.push(factory()); } } as never, { harnessId });
    return () => { for (const cleanup of cleanups.splice(0)) cleanup(); };
  };
  const leaveMain = mount("main"), leaveWorker = mount("agt_worker");
  expect(projectionService.contributorHolders().get("actspace.todo")).toEqual(["main", "agt_worker"]);
  leaveWorker();
  expect(projectionService.contributorHolders().get("actspace.todo")).toEqual(["main"]);
  const registry = projectionService.createRegistry();
  projectionService.applyContributors(registry, text => text);
  // After the first session is restored a copy may still join and leave: the id stays, the projection keeps working.
  const rejoin = mount("agt_worker");
  expect(projectionService.contributorHolders().get("actspace.todo")).toEqual(["main", "agt_worker"]);
  leaveMain(); rejoin();
  expect(projectionService.contributorHolders().has("actspace.todo")).toBe(true);
  expect(projectionService.contributorHolders().get("actspace.todo")).toEqual([]);
});
