import { expect, it, vi } from "vitest";
import { HostLiveOutput } from "../live-output.js";
import type { HostRpcOptions } from "../rpc.js";
import { fixtureRpc } from "./rpc-fixture.js";

const context = { deviceId: "d", connectionId: "c", notify() {}, onClose() {}, afterReply() {} };
const parent = "parent";
const at = "2026-12-12T01:00:00Z";

it("refreshes engine and ordinary child facts without reading pages, leaking live text or re-reading settled rows", async () => {
  const output = new HostLiveOutput();
  const events: { type: string; data: Record<string, unknown> }[] = ["codex", "claude-code", "local", "fork", "missing"].flatMap(agentId => [
    { type: "subagent/spawned", data: { agentId, kind: agentId === "missing" ? "local" : agentId, description: agentId, transcriptPath: "/t", callId: agentId, createdAt: at } },
    { type: "subagent/activation", data: { op: "start", agentId, activationId: agentId, trigger: "spawn", callId: agentId, startedAt: at, ...(agentId === "local" ? { model: "local-model" } : {}) } },
  ]);
  let tokens = 64900;
  const inspectSession = vi.fn(async (id: string) => {
    if (id === "missing") throw new Error("not readable");
    return { usage: { totalTokens: id === "local" ? 0 : tokens } };
  });
  const latestSessionEvent = vi.fn(async (id: string, type: string) => {
    if (id === "missing") throw new Error("gone");
    return { type, data: { model: id === "codex" ? "gpt-5.5" : id + "-model" } };
  });
  const readSessionProjection = vi.fn(), inspectSessionEvents = vi.fn();
  const inspectSessionEventsAfter = vi.fn(async (_id: string, after: number) => ({ lastSeq: events.length, events: events.slice(after) }));
  const rpc = fixtureRpc({ state: () => "ready", output, application: {
    inspectSession, latestSessionEvent, inspectSessionEventsAfter, readSessionProjection, inspectSessionEvents,
  } } as unknown as HostRpcOptions);
  const read = () => rpc.dispatch("sessions.panel", { sessionId: parent, panel: "subagents" }, context);
  const live = (sessionId: string) => ({ sessionId, parentSessionId: parent, agentRunId: "r", turnId: "t" });
  output.accept({ ...live("codex"), kind: "reasoning-delta", message: "private draft", messageId: "message" });
  output.accept({ ...live("claude-code"), kind: "tool-started", callId: "call", name: "bash" });
  output.accept({ ...live("local"), kind: "assistant-delta", message: "private reply", messageId: "message" });
  output.accept({ ...live("fork"), parentSessionId: "other", kind: "run-state", message: "step-started" });
  expect(await read()).toMatchObject({ runningCount: 5, childFacts: {
    codex: { model: "gpt-5.5", totalTokens: 64900, activity: "正在分析" },
    "claude-code": { model: "claude-code-model", totalTokens: 64900, activity: "正在执行工具" },
    local: { model: "local-model", totalTokens: 0, activity: "正在整理回复" },
    fork: { model: "fork-model", totalTokens: 64900 },
  } });
  tokens++;
  output.accept({ ...live("codex"), kind: "run-state", message: "request-started", model: "new-model" });
  output.clear("claude-code", "r");
  const next = await read();
  expect(next).toMatchObject({ childFacts: { codex: { totalTokens: tokens, model: "new-model", activity: "正在思考" } } });
  for (const key of ["fork", "claude-code"]) expect(next).not.toHaveProperty(["childFacts", key, "activity"]);
  expect(next).not.toHaveProperty("childFacts.missing");
  expect(JSON.stringify(next)).not.toContain("private");
  output.accept({ ...live("codex"), kind: "run-state", message: "completed" });
  expect(await read()).not.toHaveProperty("childFacts.codex.activity");
  events.push({ type: "subagent/activation", data: { op: "settle", activationId: "local", agentId: "local", status: "completed", delivery: "returned", endedAt: at } });
  expect(await read()).not.toHaveProperty("childFacts.local.activity");
  inspectSession.mockClear();
  expect(await read()).toMatchObject({ runningCount: 4, childFacts: { local: { totalTokens: 0 } } });
  expect(inspectSession).not.toHaveBeenCalledWith("local");
  expect(inspectSessionEventsAfter.mock.calls.every(([id]) => id === parent)).toBe(true);
  expect(readSessionProjection).not.toHaveBeenCalled();
  expect(inspectSessionEvents).not.toHaveBeenCalled();
  rpc.dispose();
});
