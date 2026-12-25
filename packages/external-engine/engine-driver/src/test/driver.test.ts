import { fixtureCommand, installFixture } from "./fixtures/cli.js";
import { once } from "node:events";
import { mkdtemp, readFile, rm, realpath } from "node:fs/promises";
import { getPriority, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  claudeRecordPath,
  createEngineDetector,
  detectEngine,
  EngineStartError,
  listModels,
  startEngine,
  type EngineEvent,
  type EngineId,
  type EngineProcess,
  type EngineStartOptions,
} from "../index.js";
import { autoAllowedCommand } from "../codex.js";
import { WireProcess } from "../process.js";
import { AGENT_COMMAND_NICE } from "@actspace/shared";
vi.mock("../process.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../process.js")>();
  // Windows launches Node for both --version and the handshake. The shortened
  // deadline can expire before the second process has even written its trace.
  if (process.platform === "win32") return actual;
  return {
    ...actual,
    withTimeout: <T>(work: Promise<T>, ms: number, message: string) =>
      actual.withTimeout(work, ms === 10_000 ? 300 : ms === 15_000 ? 600 : ms, message),
  };
});
const processes: EngineProcess[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(processes.splice(0).map((p) => p.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function temp() {
  const dir = await mkdtemp(join(tmpdir(), "ee-b-"));
  dirs.push(dir);
  return dir;
}
async function start(engine: EngineId, scenario = "basic", extra: Partial<EngineStartOptions> = {}) {
  const cwd = await temp(),
    trace = join(cwd, "trace.jsonl");
  const p = await startEngine(engine, {
    cwd,
    permission: "ask",
    command: fixtureCommand(engine === "codex" ? "codex" : "claude"),
    ...extra,
    env: { EE_FIXTURE_SCENARIO: scenario, EE_FIXTURE_TRACE: trace, ...extra.env },
  });
  processes.push(p);
  return {
    p,
    trace: async () =>
      (await readFile(trace, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}
async function turn(p: EngineProcess, answer: "allow" | "deny" = "allow") {
  const result: EngineEvent[] = [];
  for await (const event of p.events) {
    result.push(event);
    if (event.type === "approval") await p.respond(event.requestId, answer);
    if (event.type === "turn-end") return result;
  }
  throw new Error("No turn-end");
}
for (const engine of ["claude-code", "codex"] as const)
  describe(engine, () => {
    it("streams text, tools, exact message keys, usage and exactly one end across two turns", async () => {
      const { p } = await start(engine);
      for (let i = 0; i < 2; i++) {
        await p.send("hello");
        const events = await turn(p);
        expect(events.at(-1)).toEqual({ type: "turn-end", outcome: "completed" });
        const calls = events.filter((e) => e.type === "tool-call"),
          results = events.filter((e) => e.type === "tool-result");
        expect(calls).toHaveLength(1);
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({ callId: calls[0].callId, output: "tool OK", ok: true });
        expect(events.indexOf(calls[0])).toBeLessThan(events.indexOf(results[0]));
        for (const e of events.filter((e) => e.type === "text-delta")) {
          const full = events.find((v) => v.type === "assistant-text" && v.messageKey === e.messageKey);
          expect(full).toBeDefined();
          expect(events.indexOf(e)).toBeLessThan(events.indexOf(full!));
        }
        expect(events.filter((e) => e.type === "usage")).toContainEqual(
          expect.objectContaining({ inputTokens: 11, outputTokens: 7, cacheReadTokens: 4 }),
        );
      }
      await p.close();
      const remaining = [];
      for await (const e of p.events) remaining.push(e);
      expect(remaining).toEqual([]);
    });
    it("steers the active turn and rejects steering while idle", async () => {
      const { p, trace } = await start(engine, "hold");
      await expect(p.steer("idle")).rejects.toThrow("没有进行中");
      await p.send("hello");
      await expect(p.send("overlap")).rejects.toThrow("尚未结束");
      await p.steer("inserted");
      expect(await turn(p)).toContainEqual(expect.objectContaining({ type: "assistant-text", text: "STEER inserted" }));
      const sent = await trace();
      expect(
        sent.some((m) =>
          engine === "codex"
            ? m.method === "turn/steer" && m.params.expectedTurnId === "turn-1"
            : m.type === "user" && m.message.content === "inserted",
        ),
      ).toBe(true);
    });
    it("interrupts without exiting, then accepts another send", async () => {
      const { p } = await start(engine, "hold");
      await p.send("hello");
      await p.interrupt();
      expect((await turn(p)).at(-1)).toEqual({ type: "turn-end", outcome: "interrupted" });
      await p.send("again");
      await p.steer("again");
      expect((await turn(p)).at(-1)).toEqual({ type: "turn-end", outcome: "completed" });
    });
    it("kills a process ignoring interrupt after 2s and ends the iterable", async () => {
      const { p } = await start(engine, "stubborn");
      await p.send("hello");
      const before = Date.now();
      await p.close();
      await p.close();
      expect(Date.now() - before).toBeGreaterThanOrEqual(1900);
      expect(Date.now() - before).toBeLessThan(4000);
      const events = [];
      for await (const e of p.events) events.push(e);
      expect(events.filter((e) => e.type === "turn-end")).toHaveLength(1);
      expect(events.at(-1)).toMatchObject({ outcome: "interrupted" });
    }, 6000);
    for (const decision of ["allow", "deny"] as const)
      for (const scenario of ["approval", "file-approval"])
        it(`${scenario} ${decision} keeps call before approval and responds with the correct shape`, async () => {
          const { p, trace } = await start(engine, scenario);
          await p.send("hello");
          const events = await turn(p, decision);
          expect(events.filter((e) => e.type === "tool-call")).toHaveLength(1);
          expect(events.findIndex((e) => e.type === "tool-call")).toBeLessThan(
            events.findIndex((e) => e.type === "approval"),
          );
          expect(events.find((e) => e.type === "approval")).toMatchObject({
            kind: scenario === "approval" ? "command" : "file-change",
          });
          const frames = await trace();
          if (engine === "codex")
            expect(frames.find((m) => m.id === "approve-1").result).toEqual({
              decision: decision === "allow" ? "accept" : "decline",
            });
          else
            expect(frames.find((m) => m.type === "control_response").response.response).toMatchObject(
              decision === "allow"
                ? { behavior: "allow", updatedInput: { command: "echo OK" } }
                : { behavior: "deny", message: expect.any(String) },
            );
        });
    it("never truncates tool output", async () => {
      const { p } = await start(engine, "long-output");
      await p.send("hello");
      expect((await turn(p)).find((e) => e.type === "tool-result")).toMatchObject({ output: "X".repeat(4000) });
    });
    it("passes resume, full access, model, effort, system prompt and disables hooks", async () => {
      const { p, trace } = await start(engine, "basic", {
        resumeId: "old-id",
        permission: "full-access",
        model: "custom-model",
        effort: "high",
        appendSystemPrompt: "roles",
        autoAllowCommandPrefixes: ["actspace"],
      });
      await p.send("hello");
      await turn(p);
      const frames = await trace(),
        args = frames[0].args;
      expect(p.externalId).toBe("old-id");
      if (engine === "claude-code") {
        expect(args).toEqual(
          expect.arrayContaining([
            "--resume",
            "old-id",
            "--model",
            "custom-model",
            "--effort",
            "high",
            "--append-system-prompt",
            "roles",
            "--dangerously-skip-permissions",
            "--settings",
            '{"disableAllHooks":true}',
            "--allowedTools",
            "Bash(actspace:*)",
          ]),
        );
        expect(args).not.toContain("--session-id");
      } else {
        expect(args).toEqual(["app-server", "-c", "features.hooks=false"]);
        expect(frames.find((m) => m.method === "initialize").params.capabilities).toEqual({ experimentalApi: true });
        expect(frames.find((m) => m.method === "thread/resume").params).toMatchObject({
          threadId: "old-id",
          sandbox: "danger-full-access",
          approvalPolicy: "never",
          developerInstructions: "roles",
        });
        expect(frames.find((m) => m.method === "turn/start").params).toMatchObject({
          model: "custom-model",
          effort: "high",
        });
      }
    });
    it("omits default model and effort and uses ask permissions", async () => {
      const { p, trace } = await start(engine);
      await p.send("hello");
      await turn(p);
      const frames = await trace();
      if (engine === "claude-code") {
        expect(frames[0].args).toEqual(expect.arrayContaining(["--session-id", "--permission-prompt-tool", "stdio"]));
        expect(frames[0].args).not.toContain("--model");
        expect(frames[0].args).not.toContain("--effort");
      } else {
        expect(frames.find((m) => m.method === "thread/start").params).toMatchObject({
          approvalPolicy: "on-request",
          sandbox: "workspace-write",
        });
        expect(frames.find((m) => m.method === "turn/start").params).not.toHaveProperty("model");
        expect(frames.find((m) => m.method === "turn/start").params).not.toHaveProperty("effort");
        expect(p.recordPath).toBe("/fake/rollout.jsonl");
      }
    });
    it("reports the CLI startup error's first line", async () => {
      await expect(start(engine, "startup-error")).rejects.toEqual(
        expect.objectContaining({ name: "EngineStartError", message: "fixture startup failed" }),
      );
    });
    it("times out an unready CLI", { timeout: 25_000 }, async () => {
      await expect(start(engine, "silent")).rejects.toMatchObject({ name: "EngineStartError", message: "外部引擎在 15 秒内没有就绪" });
    });
    it("fails exactly one active turn when the process crashes", async () => {
      const { p } = await start(engine, "crash");
      await p.send("hello");
      expect((await turn(p)).at(-1)).toMatchObject({ outcome: "failed", error: "fixture crashed" });
    });
    it("returns turn errors as a single line", async () => {
      const { p } = await start(engine, "api-error");
      await p.send("hello");
      expect((await turn(p)).at(-1)).toMatchObject({ outcome: "failed", error: "fixture API failure" });
    });
  });
it("keeps a Claude turn open for a steer the CLI queued past the tool boundary (acceptance E6)", async () => {
  // 真 CLI：工具边界之后到的 steer 排队，result 之后才另起一段（先发 system init）；之前这里就发 turn-end，插入的回答被丢。
  const { p } = await start("claude-code", "late-steer");
  await p.send("hello");
  const events: EngineEvent[] = [];
  for await (const event of p.events) {
    events.push(event);
    if (event.type === "tool-result") await p.steer("DATE TOO");
    if (event.type === "turn-end") break;
  }
  const texts = events.filter((e) => e.type === "assistant-text").map((e) => (e.type === "assistant-text" ? e.text : ""));
  expect(texts).toContain("QUEUED DATE TOO");
  expect(events.filter((e) => e.type === "turn-end")).toHaveLength(1);
  expect(events.at(-1)).toEqual({ type: "turn-end", outcome: "completed" });
  expect(events.findIndex((e) => e.type === "assistant-text" && e.text === "QUEUED DATE TOO")).toBeLessThan(events.findIndex((e) => e.type === "turn-end"));
});
it("ends the turn shortly after a steer the CLI absorbed into the same reply", async () => {
  const { p } = await start("claude-code", "hold");
  await p.send("hello");
  await p.steer("inserted");
  const started = Date.now();
  expect((await turn(p)).at(-1)).toEqual({ type: "turn-end", outcome: "completed" });
  expect(Date.now() - started).toBeLessThan(1500);
});
it("attaches thinking only to text and matches split Claude block indexes", async () => {
  const { p } = await start("claude-code", "thinking");
  await p.send("hello");
  const events = await turn(p);
  const full = events.find((e) => e.type === "assistant-text");
  expect(full).toMatchObject({ thinking: "Thought" });
  expect(events.find((e) => e.type === "text-delta")).toMatchObject({
    messageKey: full!.type === "assistant-text" ? full!.messageKey : "",
  });
});
it("auto allows only the requested Codex prefix without an approval event", async () => {
  const { p, trace } = await start("codex", "auto-prefix", { autoAllowCommandPrefixes: ["actspace"] });
  await p.send("hello");
  expect((await turn(p)).some((e) => e.type === "approval")).toBe(false);
  expect((await trace()).find((m) => m.id === "approve-1").result).toEqual({ decision: "accept" });
});
it("rejects Codex question requests without an approval event", async () => {
  const { p, trace } = await start("codex", "question");
  await p.send("hello");
  expect((await turn(p)).some((e) => e.type === "approval")).toBe(false);
  expect((await trace()).find((m) => m.id === "question-1").error.code).toBe(-32601);
});
it("does not auto allow a different executable, chained command or substitution", () => {
  for (const command of [
    "actspace-evil x",
    "actspace x; rm x",
    "actspace x\nrm x",
    "actspace x && rm x",
    "actspace $(rm x)",
    "actspace `rm x`",
    "/bin/zsh -lc 'actspace x; rm x'",
  ])
    expect(autoAllowedCommand(command, ["actspace"])).toBe(false);
  expect(autoAllowedCommand(["/bin/zsh", "-lc", "actspace space board"], ["actspace"])).toBe(true);
});
it("preserves a split UTF-8 diagnostic sent by a native process", async () => {
  const wire = new WireProcess(process.execPath, ["-e", `
    const bytes = Buffer.from("fixture: 模型不可用\\nsecond line");
    const offset = Buffer.byteLength("fixture: ") + 1;
    process.stderr.write(bytes.subarray(0, offset));
    process.stdin.once("data", () => process.stderr.end(bytes.subarray(offset)));
  `], { cwd: process.cwd(), env: process.env }, () => {}, () => {});
  try {
    await once(wire.child.stderr, "data");
    wire.child.stdin.end("continue");
    await wire.exited;
    expect(wire.error("fallback")).toBe("fixture: 模型不可用");
  } finally {
    await wire.end();
  }
});

it("starts the engine below the Host's priority", async () => {
  const seen: Record<string, unknown>[] = [];
  const wire = new WireProcess(process.execPath, ["-e", `console.log(JSON.stringify({ nice: require("node:os").getPriority() }))`],
    { cwd: process.cwd(), env: process.env }, message => seen.push(message), () => {});
  try {
    await wire.exited;
    // A Host that already runs lower than the value keeps its own.
    expect(seen).toEqual([{ nice: Math.max(getPriority(), AGENT_COMMAND_NICE) }]);
  } finally {
    await wire.end();
  }
});

it("detects missing commands and throws EngineStartError", async () => {
  const env = { ...process.env, PATH: await temp() };
  for (const engine of ["claude-code", "codex"] as const) {
    expect(await detectEngine(engine, { env })).toEqual({
      available: false,
      reason: `本机没有找到 ${engine === "codex" ? "codex" : "claude"} 命令`,
    });
    await expect(startEngine(engine, { cwd: tmpdir(), permission: "ask", env })).rejects.toBeInstanceOf(
      EngineStartError,
    );
  }
});
it("finds executable paths, isolates environments and caches detection for 60s per detector", async () => {
  const dir = await temp();
  const command = await installFixture(dir, "claude");
  const env = { ...process.env, PATH: dir };
  const detector = createEngineDetector();
  expect(await detector.detect("claude-code", { env })).toEqual({ available: true, command: await realpath(command) });
  await rm(command);
  expect(await detector.detect("claude-code", { env })).toMatchObject({ available: true });
  const now = Date.now();
  const spy = vi.spyOn(Date, "now").mockReturnValue(now + 60_001);
  try {
    expect(await detector.detect("claude-code", { env })).toMatchObject({ available: false });
  } finally {
    spy.mockRestore();
  }
});
it("does not share detection results between detectors or with the plain lookup", async () => {
  const dir = await temp();
  const command = await installFixture(dir, "claude");
  const env = { ...process.env, PATH: dir };
  const first = createEngineDetector();
  expect(await first.detect("claude-code", { env })).toMatchObject({ available: true });
  await rm(command);
  expect(await first.detect("claude-code", { env })).toMatchObject({ available: true });
  expect(await createEngineDetector().detect("claude-code", { env })).toMatchObject({ available: false });
  expect(await detectEngine("claude-code", { env })).toMatchObject({ available: false });
});
it("computes the Claude project record path", () => {
  if (process.platform === "win32") {
    expect(claudeRecordPath("C:\\a\\b.c", "x", "C:\\home\\test")).toBe("C:\\home\\test\\.claude\\projects\\C--a-b-c\\x.jsonl");
  } else {
    expect(claudeRecordPath("/a/b.c", "x", "/home/test")).toBe("/home/test/.claude/projects/-a-b-c/x.jsonl");
  }
});
for (const scenario of ["basic", "model-error", "model-timeout"])
  it(`lists Claude Code models from the initialize reply: ${scenario}`, { timeout: 20_000 }, async () => {
    const dir = await temp(),
      trace = join(dir, "trace.jsonl");
    await installFixture(dir, "claude");
    const models = await listModels("claude-code", {
      env: { ...process.env, PATH: dir, EE_FIXTURE_SCENARIO: scenario, EE_FIXTURE_TRACE: trace },
    });
    expect(models).toEqual(
      scenario === "basic"
        ? [
            { id: "opus", label: "Fake Opus 9", efforts: ["low", "high", "max"] },
            { id: "sonnet", label: "Sonnet", efforts: ["low"] },
            { id: "haiku", label: "Fake Haiku 9", efforts: [] },
          ]
        : [],
    );
    // 只握手：没发用户消息，用户钩子关着。
    const frames = (await readFile(trace, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(frames.some((frame) => frame.request?.subtype === "initialize")).toBe(true);
    expect(frames.some((frame) => frame.type === "user")).toBe(false);
    expect(frames.find((frame) => frame.type === "spawn").args).toContain('{"disableAllHooks":true}');
  });
for (const scenario of ["basic", "model-error", "model-timeout"])
  it(`lists Codex models: ${scenario}`, { timeout: 20_000 }, async () => {
    const dir = await temp(), trace = join(dir, "trace.jsonl");
    await installFixture(dir, "codex");
    const models = await listModels("codex", {
      env: { ...process.env, PATH: dir, EE_FIXTURE_SCENARIO: scenario, EE_FIXTURE_TRACE: trace },
    });
    expect(models).toEqual(
      scenario === "basic"
        ? [{ id: "fake-model", label: "Fake Model", efforts: ["low", "high"], defaultEffort: "high" }]
        : [],
    );
    const frames = (await readFile(trace, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(frames.some((frame) => frame.method === "model/list")).toBe(true);
    expect(frames.some((frame) => frame.method === "turn/start")).toBe(false);
  });
it("skips a broken first PATH candidate and starts the next working installation", async () => {
  const bad = await temp(),
    good = await temp();
  await installFixture(bad, "codex", "broken first candidate");
  const command = await installFixture(good, "codex");
  const env = { ...process.env, PATH: [bad, good].join(delimiter) };
  expect(await detectEngine("codex", { env })).toEqual({
    available: true,
    command: await realpath(command),
  });
  const p = await startEngine("codex", { cwd: tmpdir(), permission: "ask", env: env as Record<string, string> });
  processes.push(p);
  await p.send("OK");
  expect((await turn(p)).at(-1)).toEqual({ type: "turn-end", outcome: "completed" });
});
it("reports the first candidate's first error line when every installation fails", async () => {
  const dir = await temp();
  await installFixture(dir, "codex", "first failure\nsecond line");
  expect(await detectEngine("codex", { env: { ...process.env, PATH: dir } })).toEqual({
    available: false,
    reason: "first failure",
  });
});
