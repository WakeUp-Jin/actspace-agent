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
trace({ type: "spawn", engine: "claude-code", args: process.argv.slice(2), pid: process.pid });
if (scenario === "startup-error") {
  console.error("fixture startup failed\nsecond error line");
  process.exit(1);
}
// 真 CLI 握手回包里 `models` 的形状：CLI 自己的 default、带说明的、只有显示名的、不支持强度的。
const INIT_MODELS = [
  { value: "default", displayName: "Default (recommended)", description: "Use the default model (currently Fake Opus 9)", supportsEffort: true, supportedEffortLevels: ["low", "high"] },
  { value: "opus", displayName: "Opus", description: "Fake Opus 9 · Best for everyday tasks", supportsEffort: true, supportedEffortLevels: ["low", "high", "max"] },
  { value: "sonnet", displayName: "Sonnet", supportsEffort: true, supportedEffortLevels: ["low"] },
  { value: "haiku", description: "Fake Haiku 9 · Fastest", supportsEffort: false },
];
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
let turn = 0,
  active = false;
const queued = [];
function text(value, suffix) {
  const id = `claude-${turn}-${suffix}`;
  send({ type: "stream_event", event: { type: "message_start", message: { id } } });
  if (scenario === "thinking") {
    send({
      type: "assistant",
      message: {
        id,
        model: "fake-claude",
        content: [{ type: "thinking", thinking: "Thought" }],
        usage: { input_tokens: 3, output_tokens: 1 },
      },
    });
  }
  const index = scenario === "thinking" ? 1 : 0;
  send({
    type: "stream_event",
    event: { type: "content_block_start", index, content_block: { type: "text", text: "" } },
  });
  send({
    type: "stream_event",
    event: { type: "content_block_delta", index, delta: { type: "text_delta", text: value } },
  });
  send({
    type: "assistant",
    message: {
      id,
      model: "fake-claude",
      content: [{ type: "text", text: value }],
      usage: { input_tokens: 11, output_tokens: 2, cache_read_input_tokens: 4, cache_creation_input_tokens: 5 },
    },
  });
  send({ type: "stream_event", event: { type: "message_delta", usage: { output_tokens: 7 } } });
  send({ type: "stream_event", event: { type: "message_stop" } });
}
function finish(value = "OK") {
  text(value, "end");
  send({ type: "result", subtype: "success", is_error: false });
  active = false;
}
function tool() {
  send({
    type: "assistant",
    message: {
      id: `tool-${turn}`,
      model: "fake-claude",
      content: [
        {
          type: "tool_use",
          id: `call-${turn}`,
          name: scenario === "file-approval" ? "Write" : "Bash",
          input: { command: "echo OK" },
        },
      ],
      usage: { input_tokens: 8, output_tokens: 3 },
    },
  });
}
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const m = JSON.parse(line);
  trace(m);
  if (m.type === "control_request") {
    if (scenario === "silent" || (scenario === "stubborn" && m.request.subtype === "interrupt")) return;
    if (m.request.subtype === "initialize") {
      if (scenario === "model-timeout") return;
      if (scenario === "model-error") {
        send({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error: "init failed" } });
        return;
      }
      send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { models: INIT_MODELS } } });
      return;
    }
    send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
    if (m.request.subtype === "interrupt" && active) {
      send({ type: "result", subtype: "success", is_error: false });
      active = false;
    }
  } else if (m.type === "user") {
    if (active) {
      if (scenario === "hold") finish("STEER " + m.message.content);
      // 像真 CLI：工具边界之后到的输入排队，当前回复结束（result）后另起一段（先发 system init）。
      if (scenario === "late-steer") queued.push(m.message.content);
      return;
    }
    turn++;
    active = true;
    if (scenario === "crash") {
      console.error("fixture crashed");
      process.exit(1);
    }
    if (scenario === "api-error") {
      send({ type: "result", is_error: true, errors: ["fixture API failure\nsecond line"] });
      active = false;
      return;
    }
    text("Before", "before");
    if (scenario === "hold" || scenario === "stubborn") return;
    tool();
    if (scenario === "approval" || scenario === "file-approval") {
      send({
        type: "control_request",
        request_id: `approve-${turn}`,
        request: {
          subtype: "can_use_tool",
          tool_use_id: `call-${turn}`,
          tool_name: scenario === "file-approval" ? "Write" : "Bash",
          input: { command: "echo OK" },
        },
      });
    } else {
      send({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: `call-${turn}`,
              content: scenario === "long-output" ? "X".repeat(4000) : "tool OK",
            },
          ],
        },
      });
      if (scenario === "late-steer") {
        // 工具结果之后、result 之前留一小段时间，让运行器在这段时间里 steer。
        setTimeout(() => {
          finish();
          if (queued.length === 0) return;
          const content = queued.splice(0).join("\n");
          turn++;
          active = true;
          send({ type: "system", subtype: "init" });
          setTimeout(() => {
            text("QUEUED " + content, "queued");
            send({ type: "result", subtype: "success", is_error: false });
            active = false;
          }, 50);
        }, 150);
      } else finish();
    }
  } else if (m.type === "control_response") {
    send({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: `call-${turn}`,
            is_error: m.response.response.behavior !== "allow",
            content: "approved response received",
          },
        ],
      },
    });
    finish();
  }
});
if (scenario === "stubborn") {
  process.stdin.on("end", () => setInterval(() => {}, 1000));
}
