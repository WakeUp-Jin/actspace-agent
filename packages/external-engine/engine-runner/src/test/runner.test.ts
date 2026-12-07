import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectEngine, startEngine, type EngineId, type EngineStartOptions } from "@actspace/engine-driver";
import { createCoreCodecRegistry } from "@actspace/session-journal";
import { SessionStore } from "@actspace/session-persistence";
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";
import type { ApprovalDecision, ApprovalRequest } from "@actspace/shared/runtime-v2";
import { OUTPUT_LIMIT, TRUNCATED_NOTE, engineSessionOf, runEngineTurn, type EngineLiveEvent, type EnginePermissionMode, type EngineSession, type EngineTurnInput } from "../index.js";

const fixtures = fileURLToPath(new URL("../../../engine-driver/src/test/fixtures/", import.meta.url));
const dirs: string[] = [];
let root = "";
let store: SessionStore;
let storage: JsonlSessionStorage;
let counter = 0;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ee-d-"));
  dirs.push(root);
  const registry = createCoreCodecRegistry();
  storage = new JsonlSessionStorage({ dataRoot: root, runtimeId: "ee-d", registry });
  store = new SessionStore({ registry }, storage);
});
afterEach(async () => {
  delete process.env.EE_FIXTURE_SCENARIO;
  delete process.env.EE_FIXTURE_TRACE;
  await storage.close();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function newSession(): Promise<EngineSession> {
  const sessionId = `ses-${++counter}`;
  return store.create({
    sessionId,
    createdAt: new Date().toISOString(),
    cwd: root,
    lineage: null,
    createdWith: {
      profileId: "test", presetId: "actspace.main", agentFormId: "actspace.main", agentFormVersion: 1, agentCompositionDigest: "x", agentMembers: [],
      initialAgentMode: "agent", runtimeContractVersion: "actspace.runtime.v2", manifestDigest: "x", plugins: [], codecSetDigest: registry().digest,
    },
  } as never);
}
function registry() { return store.options.registry; }

type Setup = {
  engine?: EngineId;
  scenario?: string;
  permission?: EnginePermissionMode;
  signal?: AbortSignal;
  broker?: (request: ApprovalRequest) => ApprovalDecision | Promise<ApprovalDecision>;
  autoReview?: (callId: string) => { approved: boolean; reason?: string };
  supplements?: EngineTurnInput["supplements"];
  entrance?: EngineTurnInput["entrance"];
  commands?: boolean;
  onLive?: (event: EngineLiveEvent) => void;
  session?: EngineSession;
  runId?: string;
};
async function run(setup: Setup = {}) {
  const session = setup.session ?? await newSession();
  process.env.EE_FIXTURE_SCENARIO = setup.scenario ?? "basic";
  const trace = join(root, `trace-${counter}.jsonl`);
  process.env.EE_FIXTURE_TRACE = trace;
  const engine = setup.engine ?? "claude-code";
  const starts: EngineStartOptions[] = [];
  const live: EngineLiveEvent[] = [];
  const brokered: ApprovalRequest[] = [];
  const result = await runEngineTurn({
    session, engine, agentRunId: setup.runId ?? "run-1", messageId: `msg-${setup.runId ?? "1"}`, content: "hello", wake: false,
    signal: setup.signal ?? new AbortController().signal, cwd: root, agentId: "agt_test",
    permissionMode: () => setup.permission ?? "default",
    live: (event) => { live.push(event); setup.onLive?.(event); },
    ...(setup.supplements ? { supplements: setup.supplements } : {}),
    ...(setup.entrance ? { entrance: setup.entrance } : {}),
    ...(setup.commands ? { prompt: async () => ({ commands: true, system: "SYS" }) } : {}),
    approval: {
      broker: async (request) => {
        brokered.push(request);
        if (!setup.broker) throw new Error("no broker");
        return setup.broker(request);
      },
      ...(setup.autoReview ? { autoReview: async (input) => setup.autoReview!(input.callId) } : {}),
    },
    driver: {
      detect: detectEngine,
      start: (id, options) => { starts.push(options); return startEngine(id, options); },
      command: join(fixtures, engine === "codex" ? "fake-codex.mjs" : "fake-claude.mjs"),
    },
  });
  await session.flush();
  const inspected = await store.inspect(session.header.sessionId);
  return { session, result, starts, live, brokered, events: inspected.events, inspected, trace };
}
const types = (events: readonly { type: string }[]) => events.map((event) => event.type);
const data = <T = Record<string, unknown>>(events: readonly { type: string; data: unknown }[], type: string) => events.filter((event) => event.type === type).map((event) => event.data as T);

describe("engine runner", () => {
  it("writes a whole turn in validator order and returns the final text", async () => {
    const { result, events, inspected, live } = await run();
    expect(result.reason).toBe("completed");
    expect(result.finalText).toBe("OK");
    expect(result.steps).toBe(2);
    expect(inspected.validation).not.toBeNull();
    expect(inspected.accessState).not.toBe("corrupt");
    const order = types(events);
    expect(order[0]).toBe("turn/start");
    expect(order.at(-1)).toBe("turn/end");
    expect(order).not.toContain("request/system-prompt");
    expect(order).not.toContain("request/tools");
    expect(order.filter((type) => type === "step/start")).toHaveLength(2);
    const call = data<{ name: string; args: unknown }>(events, "tool/call")[0]!;
    expect(call.name).toBe("Bash");
    const res = data<{ summary: string; status: string; modelOutput: string }>(events, "tool/result")[0]!;
    expect(res.status).toBe("completed");
    expect(res.summary).toContain("echo OK");
    const assistant = data<{ messageId: string }>(events, "assistant/message");
    const deltas = live.filter((event) => event.kind === "assistant-delta");
    expect(deltas.length).toBeGreaterThan(0);
    expect(assistant.map((item) => item.messageId)).toContain(deltas.at(-1)!.messageId);
    expect(data<{ reason: string }>(events, "turn/end")[0]!.reason).toBe("completed");
  });

  it("records the engine session in the Journal so the next turn resumes it", async () => {
    const first = await run();
    expect(first.starts[0]!.resumeId).toBeUndefined();
    const ref = engineSessionOf(first.session);
    expect(ref?.engine).toBe("claude-code");
    expect(ref?.externalId).toBeTruthy();
    const second = await run({ session: first.session, runId: "2" });
    expect(second.starts[0]!.resumeId).toBe(ref!.externalId);
    expect(second.result.error).toBeUndefined();
    expect(second.result.reason).toBe("completed");
  });

  it("runs a Codex turn through the same path", async () => {
    const { result, events, inspected } = await run({ engine: "codex" });
    expect(result.reason).toBe("completed");
    expect(inspected.accessState).not.toBe("corrupt");
    expect(types(events)[0]).toBe("turn/start");
    expect(types(events).at(-1)).toBe("turn/end");
    expect(types(events)).toContain("tool/result");
  });

  it("keeps the first 2000 characters of a long output with the record path and call id in text and detail", async () => {
    const { events } = await run({ scenario: "long-output" });
    const res = data<{ modelOutput: { type: string; text: string }[]; detail: unknown[] }>(events, "tool/result")[0]!;
    const text = res.modelOutput.map((block) => block.text).join("\n");
    expect(text).toContain(TRUNCATED_NOTE);
    expect(text).toContain("call-1");
    expect(text).toContain(".jsonl");
    expect(text.startsWith("X".repeat(OUTPUT_LIMIT))).toBe(true);
    expect(text).not.toContain("X".repeat(OUTPUT_LIMIT + 1));
    expect(JSON.stringify(res.detail)).toContain("call-1");
    expect(JSON.stringify(res.detail)).toContain(".jsonl");
  });

  it("fails the turn with the first line of the CLI error and writes no steps", async () => {
    const { result, events } = await run({ scenario: "startup-error" });
    expect(result.reason).toBe("failed");
    expect(result.error).toContain("fixture startup failed");
    expect(types(events)).toEqual(["turn/start", "user/message", "turn/end"]);
  });

  it("sends a mid-run insert with steer after the step that was running", async () => {
    let ready = false, claimed = false;
    const { result, trace, live } = await run({
      onLive: (event) => { if (event.kind === "tool-started") ready = true; },
      supplements: { has: () => ready && !claimed, claim: async () => { claimed = true; return [{ id: "ins-1", content: "ALSO DO THIS" }]; } },
    });
    expect(result.reason).toBe("completed");
    expect(await readFile(trace, "utf8")).toContain("ALSO DO THIS");
    expect(live.some((event) => event.kind === "inbox-claimed" && event.messageId === "ins-1")).toBe(true);
  });

  it("checks the inbox once more when the engine says it is done and keeps going in the same turn", async () => {
    let ready = false, claimed = false;
    const { result, trace, events } = await run({
      onLive: (event) => { if (event.kind === "assistant-delta" && event.message === "OK") ready = true; },
      supplements: { has: () => ready && !claimed, claim: async () => { claimed = true; return [{ id: "ins-2", content: "AGAIN PLEASE" }]; } },
    });
    expect(result.reason).toBe("completed");
    expect(await readFile(trace, "utf8")).toContain("AGAIN PLEASE");
    expect(types(events).filter((type) => type === "turn/start")).toHaveLength(1);
    expect(types(events).filter((type) => type === "step/start").length).toBeGreaterThan(2);
  });

  it("answers an approval in default mode with once and writes asked and decided", async () => {
    const { result, events, brokered } = await run({
      scenario: "approval",
      broker: (request) => ({ requestId: request.requestId, kind: "once", decidedAt: new Date().toISOString() }),
    });
    expect(brokered).toHaveLength(1);
    expect(result.reason).toBe("completed");
    expect(types(events)).toContain("permission/asked");
    expect(types(events)).toContain("permission/decided");
    expect(data<{ status: string }>(events, "tool/result")[0]!.status).toBe("completed");
    const order = types(events);
    expect(order.indexOf("tool/call")).toBeLessThan(order.indexOf("permission/asked"));
  });

  it("fails the tool when the user denies", async () => {
    const { events } = await run({
      scenario: "approval",
      broker: (request) => ({ requestId: request.requestId, kind: "deny", code: "user-denied", decidedAt: new Date().toISOString() }),
    });
    expect(data<{ status: string }>(events, "tool/result")[0]!.status).not.toBe("completed");
  });

  it("auto-review tries first: approved means no prompt, not approved falls to the user", async () => {
    const approved = await run({ scenario: "approval", permission: "auto-review", autoReview: () => ({ approved: true, reason: "safe" }) });
    expect(approved.brokered).toHaveLength(0);
    expect(data<{ status: string }>(approved.events, "tool/result")[0]!.status).toBe("completed");
    const refused = await run({
      scenario: "approval", permission: "auto-review", autoReview: () => ({ approved: false }),
      broker: (request) => ({ requestId: request.requestId, kind: "once", decidedAt: new Date().toISOString() }),
    });
    expect(refused.brokered).toHaveLength(1);
  });

  it("full-access starts the engine without prompts and never asks the user", async () => {
    const { starts, brokered, events } = await run({ scenario: "approval", permission: "full-access" });
    expect(starts[0]!.permission).toBe("full-access");
    expect(brokered).toHaveLength(0);
    expect(data<{ status: string }>(events, "tool/result")[0]!.status).toBe("completed");
  });

  it("interrupts on stop and ends the turn as aborted with every step closed", async () => {
    const controller = new AbortController();
    const { result, events, inspected } = await run({
      scenario: "hold", signal: controller.signal,
      onLive: (event) => { if (event.kind === "assistant-delta") controller.abort("user-stop"); },
    });
    expect(result.reason).toBe("aborted");
    expect(data<{ reason: string }>(events, "turn/end")[0]!.reason).toBe("aborted");
    expect(types(events).filter((type) => type === "step/start")).toHaveLength(types(events).filter((type) => type === "step/end").length);
    expect(inspected.accessState).not.toBe("corrupt");
  });

  it("closes the process 2 seconds after the interrupt when the engine ignores it", async () => {
    const controller = new AbortController();
    const started = Date.now();
    const { result } = await run({
      scenario: "stubborn", signal: controller.signal,
      onLive: (event) => { if (event.kind === "assistant-delta") controller.abort("user-stop"); },
    });
    expect(result.reason).toBe("aborted");
    expect(Date.now() - started).toBeGreaterThanOrEqual(1900);
  }, 20_000);

  it("issues a token per turn with the command environment and revokes it at the end", async () => {
    let revoked = 0;
    const { starts } = await run({
      commands: true,
      entrance: { address: "/tmp/e.sock", cliBinDir: "/tmp/bin", issueToken: () => ({ token: "tok", revoke: () => { revoked++; } }) },
    });
    const env = starts[0]!.env!;
    expect(env.ACTSPACE_ENTRANCE).toBe("/tmp/e.sock");
    expect(env.ACTSPACE_TOKEN).toBe("tok");
    expect(env.ACTSPACE_NODE).toBe(process.execPath);
    expect(env.PATH!.startsWith("/tmp/bin")).toBe(true);
    expect(starts[0]!.appendSystemPrompt).toBe("SYS");
    expect(revoked).toBe(1);
  });
});
