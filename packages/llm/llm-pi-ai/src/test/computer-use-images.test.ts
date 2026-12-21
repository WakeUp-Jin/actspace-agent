import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import type { LlmAdapterDispatchInput, LlmMessage } from "@actspace/llm-service";
import { LegacyProxyWireEngine } from "../legacy-proxy-wire-engine.js";

// Valid 1×1 grayscale PNGs with distinct pixels. Trace only their short content digests.
function png(gray: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4), crc = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, crc]);
  };
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", Buffer.from("00000001000000010800000000", "hex")),
    chunk("IDAT", deflateSync(Buffer.from([0, gray]))), chunk("IEND", Buffer.alloc(0))]);
}
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);
const stored = new Map(["attachment", "F4", "F5", "F6", "F1"].map((id, index) => [id, png(index * 48)]));
const image = (artifactId: string) => ({ type: "image", artifactId, mimeType: "image/png" } as const);

function request(frames: string[], attempt: number): LlmAdapterDispatchInput {
  const messages: LlmMessage[] = [
    { role: "user", content: [{ type: "text", text: "compare" }, image("attachment")] },
    { role: "assistant", content: frames.map(callId => ({ type: "tool-call", callId, name: "computer_use", arguments: "{}" })) },
    ...frames.map((callId): LlmMessage => ({ role: "tool", callId, content: [{ type: "text", text: callId }, ...(stored.has(callId) ? [image(callId)] : [])] })),
  ];
  return { request: { requestId: "r" + attempt, sessionId: "s", routeId: "default", model: "fixture", messages, tools: [], options: {} },
    credential: { apiKey: "fixture" }, signal: new AbortController().signal } as LlmAdapterDispatchInput;
}

type Part = { role?: string; type?: string; image_url?: string; source?: { data: string }; content?: Part[] };
function collect(parts: Part[], role?: string): string[] {
  return parts.flatMap(part => {
    const next = part.type === "tool_result" ? "tool_result" : part.role ?? role;
    if (Array.isArray(part.content)) return collect(part.content, next);
    const encoded = part.source?.data ?? part.image_url?.split(",")[1];
    return encoded ? [next + "/" + digest(Buffer.from(encoded, "base64"))] : [];
  });
}

it.each(["openai-responses", "anthropic-messages"] as const)("checks distinct frame digests, role, attachment, retry and unavailable image with %s", async route => {
  const modelFacts = { contextWindow: 128_000, maxTokens: 8_000, input: ["text", "image"] as const };
  const output: string[][] = [];
  const engine = new LegacyProxyWireEngine({
    route, providerId: "openrouter", baseUrl: "https://openrouter.ai/api/v1", modelFacts,
    readArtifact: async (sessionId, id) => {
      expect(sessionId).toBe("s");
      const data = stored.get(id);
      if (!data) throw new Error("unavailable");
      return { data, mimeType: "image/png" };
    },
    loadSdk: async () => class {
      responses = { create: async ({ input }: { input: Part[] }) => {
        output.push(collect(input));
        return (async function* () { yield { type: "response.completed", response: { output: [], usage: {} } }; })();
      } };
      messages = { stream: ({ messages }: { messages: Part[] }) => {
        output.push(collect(messages));
        return (async function* () { yield { type: "message_start", message: { usage: {} } }; yield { type: "message_stop" }; })();
      } };
    } as never,
  });
  const scenarios = [["F4", "F5", "F6"], ["F5", "F6", "F1"], ["F5", "F6", "F1"], ["F4", "missing", "F6"]];
  for (const [attempt, frames] of scenarios.entries()) {
    const input = request(frames, attempt);
    const ids = input.request.messages.flatMap(m => typeof m.content === "string" ? [] : m.content.flatMap(b => b.type === "image" ? [b.artifactId] : []));
    expect(ids).toEqual(["attachment", ...frames.filter(id => stored.has(id))]);
    for await (const _event of await engine.stream(input)) { /* consume SDK boundary */ }
    expect(output[attempt]).toEqual(ids.map(id =>
      (id === "attachment" || route === "openai-responses" ? "user" : "tool_result") + "/" + digest(stored.get(id)!)));
    expect(JSON.stringify(input.request.messages)).not.toContain("base64");
    if (process.env.ACTSPACE_IMAGE_TEST_TRACE === "1") console.log({ route, attempt, frames, ids, digestsByRole: output[attempt] });
  }
  expect(output[1]).toEqual(output[2]);
});
