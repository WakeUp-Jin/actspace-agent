#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.argv.includes("--version")) {
  console.log("fixture 1.0");
  process.exit(0);
}
const scenario = process.env.EE_FIXTURE_SCENARIO || "basic";
const trace = (value) => {
  if (process.env.EE_FIXTURE_TRACE) appendFileSync(process.env.EE_FIXTURE_TRACE, JSON.stringify(value) + "\n");
};
trace({ type: "spawn", engine: "codex", args: process.argv.slice(2), pid: process.pid });
if (scenario === "startup-error") {
  console.error("fixture startup failed\nsecond error line");
  process.exit(1);
}
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const reply = (m, result = {}) => send({ id: m.id, result });
let turn = 0,
  thread = "fake-thread",
  active = false;
const notify = (method, params) => send({ method, params: { threadId: thread, turnId: `turn-${turn}`, ...params } });
function text(value, suffix) {
  const item = { id: `codex-${turn}-${suffix}`, type: "agentMessage", text: value };
  notify("item/agentMessage/delta", { itemId: item.id, delta: value });
  notify("item/completed", { item });
  notify("thread/tokenUsage/updated", {
    tokenUsage: {
      last: { inputTokens: 11, outputTokens: 7, cachedInputTokens: 4 },
      total: { inputTokens: 999, outputTokens: 999 },
    },
  });
}
function finish(value = "OK", status = "completed") {
  if (status === "completed") text(value, "end");
  notify("turn/completed", { turn: { id: `turn-${turn}`, status } });
  active = false;
}
function tool() {
  const item = {
    id: `call-${turn}`,
    type: scenario === "file-approval" ? "fileChange" : "commandExecution",
    command: "echo OK",
  };
  notify("item/started", { item });
}
function result(ok = true) {
  notify("item/completed", {
    item: {
      id: `call-${turn}`,
      type: scenario === "file-approval" ? "fileChange" : "commandExecution",
      status: ok ? "completed" : "declined",
      aggregatedOutput: scenario === "long-output" ? "X".repeat(4000) : "tool OK",
      exitCode: ok ? 0 : 1,
    },
  });
  finish();
}
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const m = JSON.parse(line);
  trace(m);
  if (scenario === "silent") return;
  if (m.method === "initialize") reply(m, { userAgent: "fake" });
  else if (m.method === "thread/start" || m.method === "thread/resume") {
    thread = m.params.threadId || thread;
    reply(m, { thread: { id: thread, path: "/fake/rollout.jsonl" }, model: "fake-codex" });
  } else if (m.method === "model/list") {
    if (scenario === "model-timeout") return;
    if (scenario === "model-error") {
      send({ id: m.id, error: { message: "model list failed" } });
      return;
    }
    reply(m, {
      data: [
        {
          id: "model-id",
          model: "fake-model",
          displayName: "Fake Model",
          supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }],
          defaultReasoningEffort: "high",
        },
      ],
      nextCursor: null,
    });
  } else if (m.method === "turn/start") {
    turn++;
    active = true;
    reply(m, { turn: { id: `turn-${turn}` } });
    notify("turn/started", { turn: { id: `turn-${turn}` } });
    if (scenario === "crash") {
      console.error("fixture crashed");
      process.exit(1);
    }
    if (scenario === "api-error") {
      notify("turn/completed", {
        turn: { id: `turn-${turn}`, status: "failed", error: { message: "fixture API failure\nsecond line" } },
      });
      active = false;
      return;
    }
    text("Before", "before");
    if (scenario === "hold" || scenario === "stubborn") return;
    tool();
    if (["approval", "file-approval", "auto-prefix"].includes(scenario)) {
      send({
        id: `approve-${turn}`,
        method:
          scenario === "file-approval" ? "item/fileChange/requestApproval" : "item/commandExecution/requestApproval",
        params: {
          threadId: thread,
          turnId: `turn-${turn}`,
          itemId: `call-${turn}`,
          command: scenario === "auto-prefix" ? "/bin/zsh -lc 'actspace space board'" : "echo OK",
        },
      });
    } else if (scenario === "question")
      send({ id: `question-${turn}`, method: "item/tool/requestUserInput", params: { threadId: thread } });
    else result();
  } else if (m.method === "turn/steer") {
    if (m.params.expectedTurnId !== `turn-${turn}`) {
      send({ id: m.id, error: { message: "wrong turn id" } });
      return;
    }
    reply(m);
    finish("STEER " + m.params.input[0].text);
  } else if (m.method === "turn/interrupt") {
    if (scenario === "stubborn") return;
    reply(m);
    if (active) finish("", "interrupted");
  } else if (m.id !== undefined && !m.method) result(m.result?.decision === "accept" || Boolean(m.error));
});
if (scenario === "stubborn") process.stdin.on("end", () => setInterval(() => {}, 1000));
