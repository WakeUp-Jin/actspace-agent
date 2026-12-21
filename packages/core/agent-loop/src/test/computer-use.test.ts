import { expect, it } from "vitest";
import { EMPTY_LLM_USAGE, type LlmStreamEvent } from "@actspace/llm-service";
import { runToolStreamFixture } from "../testing.js";

it.each(["success", "denied", "step-limit"])("protects computer_use arguments across live, journal, model and execution paths on %s", async kind => {
  const name = "computer_use", args = { action: "type", frameId: "F3", text: "private typed content" };
  const executed: unknown[] = [], requests: unknown[] = [];
  let turns = 0;
  const { events, journal } = await runToolStreamFixture({
    mode: "agent", maxSteps: kind === "step-limit" ? 1 : 3,
    onMessages: messages => requests.push(messages),
    registerTools: runtime => {
      if (kind === "denied") return;
      runtime.register({
        definition: { abiVersion: 2, pluginId: "actspace.computer-use", name, definitionVersion: 1, description: "test",
          inputSchema: { type: "object", properties: { action: { type: "string" }, frameId: { type: "string" }, text: { type: "string" } } },
          effects: [], modes: ["agent"], concurrency: "exclusive", sensitiveArgumentPaths: ["/text"], resultSchemaVersion: 1 },
        executor: { execute: async input => { executed.push(input); return { status: "completed", summary: "sent", modelOutput: [{ type: "text", text: "sent" }] }; } },
      });
    },
    stream: async function* (): AsyncGenerator<LlmStreamEvent> {
      if (turns++) { yield { type: "done", stopReason: "stop", usage: EMPTY_LLM_USAGE, content: [{ type: "text", text: "done" }] }; return; }
      yield { type: "tool-call-delta", callId: "type", name, argumentsDelta: JSON.stringify(args) };
      yield { type: "done", stopReason: "tool-use", usage: EMPTY_LLM_USAGE, content: [{ type: "tool-call", callId: "type", name, arguments: JSON.stringify(args) }] };
    },
  });
  expect(executed).toEqual(kind === "success" ? [args] : []);
  expect(journal.find(event => event.type === "tool/call")?.data).toMatchObject({ args: { text: "[REDACTED]" } });
  expect(JSON.stringify({ events, journal, requests })).not.toContain(args.text);
  expect(events.some(event => event.kind === "tool-call-delta")).toBe(false);
});
