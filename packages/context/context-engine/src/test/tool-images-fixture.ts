import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { coreEvent, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { createCoreCodecRegistry, SessionJournal, type ToolImageBlock, type ToolImageRecord } from "@actspace/session-journal";
import { ContextEngine } from "../engine.js";

export const pluginId = "actspace.computer-use";
export const name = "computer_use";
export const ids = { agentRunId: "run", turnId: "turn", stepId: "initial", requestId: "request" };
export const append = { surface: { kind: "append" } } as const;
export const tool = { name, description: "Tool", definitionVersion: 1, definitionDigest: "tool", inputSchema: {} };

// Valid one-pixel grayscale images, with a different digest for each test observation.
export function image(number: number) {
  const chunk = (name: string, bytes: number[] | Uint8Array) => {
    const data = Buffer.concat([Buffer.from(name), Buffer.from(bytes)]);
    const result = Buffer.alloc(data.length + 8);
    result.writeUInt32BE(bytes.length);
    data.copy(result, 4);
    result.writeUInt32BE(crc32(data), 4 + data.length);
    return result;
  };
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]),
    chunk("IDAT", deflateSync(Buffer.from([0, number]))), chunk("IEND", []),
  ]);
}

export function frame(number: number, kind: "capture" | "recall" = "capture"): ToolImageBlock {
  const bytes = image(number);
  const frameId = "F" + number;
  return {
    type: "artifact", label: frameId,
    artifact: { artifactId: "image-" + number, mediaType: "image/png", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") },
    imageHistory: { sessionId: "s", pluginId, name, frameId, limit: 3, kind, action: "screenshot", capturedAt: "2026-12-20T01:23:00.000Z", delivery: "not_sent", width: 1, height: 1 },
  };
}

export function begin(journal = new SessionJournal({ registry: createCoreCodecRegistry() })) {
  journal.append(coreEvent("turn/start", { turnId: ids.turnId, agentRunId: ids.agentRunId, mode: "agent", modeRevision: 0 }));
  journal.append(coreEvent("step/start", { ...ids, stepIndex: 1 }));
  return journal;
}

export function next(journal: SessionJournal, before: string, after: string) {
  journal.append(coreEvent("step/end", { turnId: ids.turnId, stepId: before, reason: "tool-use" }));
  journal.append(coreEvent("step/start", { ...ids, stepId: after, stepIndex: 2 }));
}

export function result(journal: SessionJournal, callId: string, block: ToolImageBlock) {
  const summary = block.imageHistory.kind + " " + block.imageHistory.frameId;
  journal.append(coreEvent("tool/call", { ...ids, name, pluginId, callId, args: {} }));
  journal.append(coreEvent("tool/result", {
    name, pluginId, callId, status: "completed", summary, modelOutput: [{ type: "text", text: summary }, block],
    artifacts: [block.artifact], renderer: null, detail: [], failure: null,
  }, append));
}

export function capture(journal: SessionJournal, count = 6) {
  for (let n = 1; n <= count; n++) result(journal, "call-" + n, frame(n));
}

export async function request(journal: SessionJournal, stepId: string, options: {
  readonly sessionId?: string; readonly disabled?: boolean; readonly requestId?: string;
  readonly read?: (id: string, expected: ToolImageRecord | undefined) => string;
} = {}) {
  const sessionId = options.sessionId ?? "s";
  const engine = new ContextEngine({
    session: { header: { sessionId }, journal, lastSeq: journal.lastSeq, append: async event => journal.append(event), flush: async () => {} },
    resolveArtifact: async (_, id, expected) => ({ mediaType: options.read?.(id, expected) ?? "image/png", path: "/host/path" }),
    resolve: req => ({
      request: req, content: { system: { sections: [], modelFacts: [] }, conversation: journal.surface, tools: options.disabled ? [] : [tool], supplements: [] },
      status: { throughJournalSeq: journal.lastSeq, cycle: 0, paths: [], facts: [], plugins: {} },
    }),
  });
  const context = await engine.getContext({ sessionId, stepId, requestId: options.requestId ?? "req", routeId: "route", model: "model", options: {} });
  const { messages } = await engine.toLlmInput(context);
  const images = messages.flatMap(message => typeof message.content === "string" ? [] :
    message.content.flatMap(block => block.type === "image" ? [block.artifactId] : []));
  return { messages, images };
}

export function otherImages(journal: SessionJournal) {
  const ordinary = (id: string): RuntimeJsonValue => ({ type: "artifact", artifact: { artifactId: id, mediaType: "image/png" } });
  journal.append(coreEvent("user/message", { messageId: "user", agentRunId: ids.agentRunId, content: [ordinary("attachment")] }, append));
  const calls = [{ name, callId: "call-6" }, { name: "browser_cua", callId: "browser" }, { name: "read_file", callId: "file" }];
  journal.append(coreEvent("request/header", { ...ids, routeId: "route", model: "model", contextWindow: null, attempt: 1, agentMode: "agent", agentModeRevision: 0 }));
  journal.append(coreEvent("request/context", { ...ids, snapshot: {} }));
  journal.append(coreEvent("assistant/message", { ...ids, messageId: "assistant", finishReason: "tool-use", usage: {},
    content: calls.map(call => ({ ...call, type: "tool-call", arguments: "{}" })),
  }, append));
  result(journal, "call-6", frame(6));
  for (const call of calls.slice(1)) {
    journal.append(coreEvent("tool/call", { ...ids, ...call, pluginId: "other", args: {} }));
    journal.append(coreEvent("tool/result", { ...call, pluginId: "other", status: "completed", summary: "", modelOutput: [ordinary(call.callId)], artifacts: [], detail: [], failure: null, renderer: null }, append));
  }
}
